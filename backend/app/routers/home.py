"""Home page data: new releases from your top artists (Spotify, background refresh) and
albums / artists you have not played for a while (DB only).

`/new-releases` never waits on Spotify: a stale or missing per-user result starts one background
refresh (`refresh_new_releases`) and the request returns what it has with `pending: true`. The
result lives in `ExternalCache` (`home:new-releases:<user id>`).
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlmodel import Session

from .. import catalog_merge, external_cache
from .. import schemas as s
from .. import spotify_catalog as spc
from .. import stats_agg as sa
from ..auth import CurrentUser, current_user
from ..db import get_engine, run_db
from ..models import ExternalCache
from ..tracks_repo import iso
from .stats import _context, period

log = logging.getLogger("bootleg.home")

router = APIRouter(prefix="/api/home", dependencies=[Depends(current_user)])

ARTISTS = 10  # top artists checked for new releases
RECENT_DAYS = 90
MAX_RELEASES = 24
FRESH_COMPLETE = timedelta(hours=6)
FRESH_PARTIAL = timedelta(minutes=30)
STALE_DAYS = 60
MIN_ALBUM_STREAMS = 6
MIN_ARTIST_STREAMS = 10
REDISCOVER_LIMIT = 12

FAIL_COOLDOWN = 600.0  # seconds after a refresh where every artist failed (Spotify down or rate limited)

_tasks: dict[int, asyncio.Task[None]] = {}
_failed_at: dict[int, float] = {}  # user id -> monotonic time of the last refresh that found nothing


def _key(user_id: int) -> str:
    return f"home:new-releases:{user_id}"


def _utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _read(user_id: int) -> tuple[dict, datetime] | None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, _key(user_id))
        return (json.loads(row.value_json), _utc(row.fetched_at)) if row else None


def _top_artists(user_id: int) -> list[tuple[str, str | None]]:
    """(name, YT artist id) of the most streamed artists in the last 90 days, topped up from all time."""
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, period(days=RECENT_DAYS, from_=None, to=None, tz=0))
    every = sa.roll_up(ctx.ident, ctx.metas, ctx.all_time).artists
    out: dict[str, tuple[str, str | None]] = {}
    for roll in (ctx.roll.artists, every):
        for key, _acc in sa.ranked(roll, "streams", lambda k: ctx.ident.artists[k].name.lower()):
            a = ctx.ident.artists[key]
            if a.name.strip() and key not in out and len(out) < ARTISTS:
                out[key] = (a.name, a.artist_id)
    return list(out.values())


async def refresh_new_releases(user_id: int) -> None:
    """Look up the user's top artists' recent Spotify releases and cache the merged list."""
    artists = await run_db(_top_artists, user_id)
    today = datetime.now(timezone.utc).date()
    oldest = today - timedelta(days=RECENT_DAYS)
    items: list[dict] = []
    seen: set[str] = set()
    complete, ok = True, 0
    for name, yt_id in artists:
        try:
            ids = await spc.artist_candidates(name)
            rows = await spc.artist_recent(ids[0]) if ids else []
        except spc.SpotifyError as exc:
            log.info("new releases: %s skipped: %s", name, exc)
            complete = False
            if "paused" in str(exc):
                break
            continue
        ok += 1
        mine: list[dict] = []
        # Albums and EPs first: a single that shares the album's title is dropped, not the album.
        for r in sorted(rows, key=lambda r: r.get("kind") == "single"):
            try:
                day = datetime.strptime(r["date"], "%Y-%m-%d").date()
            except ValueError:
                continue
            if not oldest <= day <= today or r["id"] in seen or any(catalog_merge.same_album(r["title"], m["title"]) for m in mine):
                continue
            seen.add(r["id"])
            item = s.NewRelease(
                browse_id=r["id"], title=r["title"], artist=r["artist"], artist_id=yt_id, release_date=r["date"],
                kind=r["kind"], track_count=r["trackCount"], artwork_url=s.proxy_url(r.get("art")),
            ).model_dump(by_alias=True)
            mine.append(item)
        items += mine
    if artists and ok == 0:
        _failed_at[user_id] = time.monotonic()  # polls stop retrying until the cooldown ends
        return
    _failed_at.pop(user_id, None)
    items.sort(key=lambda i: i["title"])
    items.sort(key=lambda i: i["releaseDate"], reverse=True)
    items = items[:MAX_RELEASES]
    rows_out: dict[str, object] = {_key(user_id): {"items": items, "complete": complete}}
    for i in items:
        if i["artistId"]:
            rows_out[f"catartist:{i['browseId']}"] = {"v": i["artistId"]}
    await run_db(external_cache.write_many, rows_out)


def _start_refresh(user_id: int) -> None:
    task = _tasks.get(user_id)
    if task is not None and not task.done():
        return

    async def job() -> None:
        try:
            await refresh_new_releases(user_id)
        except Exception:  # noqa: BLE001 - a background job must not die loudly
            log.exception("new releases refresh failed")
        finally:
            _tasks.pop(user_id, None)

    _tasks[user_id] = asyncio.create_task(job())


@router.get("/new-releases", response_model=s.HomeNewReleases)
async def new_releases(user: CurrentUser) -> s.HomeNewReleases:
    if not spc.enabled():
        return s.HomeNewReleases(items=[], pending=False, updated_at=None)
    hit = await run_db(_read, user.id)
    items = [s.NewRelease.model_validate(i) for i in hit[0]["items"]] if hit else []
    updated = iso(hit[1]) if hit else None
    if hit:
        ttl = FRESH_COMPLETE if hit[0].get("complete") else FRESH_PARTIAL
        if datetime.now(timezone.utc) - hit[1] <= ttl:
            return s.HomeNewReleases(items=items, pending=False, updated_at=updated)
    failed = _failed_at.get(user.id)
    if failed is not None and time.monotonic() - failed < FAIL_COOLDOWN:
        return s.HomeNewReleases(items=items, pending=False, updated_at=updated)
    _start_refresh(user.id)
    return s.HomeNewReleases(items=items, pending=True, updated_at=updated)


def _rediscover(user_id: int) -> s.HomeRediscover:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, period(days=0, from_=None, to=None, tz=0))
    cutoff = datetime.now(timezone.utc) - timedelta(days=STALE_DAYS)

    def old(acc: sa.Acc) -> bool:
        return bool(acc.last) and _utc(datetime.fromisoformat(acc.last)) < cutoff

    albums = [
        s.RediscoverAlbum(
            key=k, title=a.title, artist=ctx.ident.artists[a.artist_key].name, album_id=a.album_id,
            artwork_url=a.artwork_url, streams=acc.streams, last_played_at=iso(datetime.fromisoformat(acc.last)))
        for k, acc in sa.ranked(ctx.roll.albums, "streams", lambda k: ctx.ident.albums[k].title.lower())
        if acc.streams >= MIN_ALBUM_STREAMS and old(acc) and (a := ctx.ident.albums[k]).album_id
    ][:REDISCOVER_LIMIT]
    artists = [
        s.RediscoverArtist(
            key=k, name=a.name, artist_id=a.artist_id, artwork_url=a.artwork_url, streams=acc.streams,
            last_played_at=iso(datetime.fromisoformat(acc.last)))
        for k, acc in sa.ranked(ctx.roll.artists, "streams", lambda k: ctx.ident.artists[k].name.lower())
        if acc.streams >= MIN_ARTIST_STREAMS and old(acc) and (a := ctx.ident.artists[k]).artist_id
    ][:REDISCOVER_LIMIT]
    return s.HomeRediscover(albums=albums, artists=artists)


@router.get("/rediscover", response_model=s.HomeRediscover)
async def rediscover(user: CurrentUser) -> s.HomeRediscover:
    return await run_db(_rediscover, user.id)
