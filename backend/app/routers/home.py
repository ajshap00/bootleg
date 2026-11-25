"""Home page data: new releases from your top artists (Spotify, background refresh), songs and
artists picked for you (YouTube Music radio, background refresh), albums / artists you have not
played for a while and albums / artists to dive into (DB only).

`/new-releases` and `/for-you` never wait on the network: a stale or missing per-user result
starts one background refresh (`refresh_new_releases`, `refresh_for_you`) and the request returns
what it has with `pending: true`. Results live in `ExternalCache` (`home:new-releases:<user id>`,
`home:for-you:<user id>`).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends
from sqlmodel import Session, col, select

from .. import catalog_merge, external_cache, genres
from .. import schemas as s
from .. import spotify_catalog as spc
from .. import spotify_match as sm
from .. import stats_agg as sa
from .. import youtube_service as yt
from ..auth import CurrentUser, current_user
from ..db import get_engine, run_db
from ..models import ExternalCache, Like
from ..titles import primary_artist
from ..tracks_repo import RESOLVE_PREFIXES, iso, parse_track
from .stats import _context, _metas, _per_track, period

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


# ---------------------------------------------------------------- for you

FY_SEEDS = 8  # songs whose YouTube Music radio is read, at most one per artist
FY_SEED_SCAN = 80  # songs looked at to find FY_SEEDS with a playable YouTube id
FY_RELATED = 25  # radio tracks per seed
FY_CONCURRENCY = 3
FY_POOL = 100  # candidates cached
FY_POOL_PER_ARTIST = 3
FY_TRACKS = 30  # returned per request
FY_PER_ARTIST = 2
FY_ARTISTS = 12
FY_ARTIST_POOL = 40
FY_GENRES = 5  # genre mixes, the user's top genres first
FY_GENRE_SEEDS = 4  # seed songs per genre mix, one per artist
FY_GENRE_MIN_SEEDS = 2  # a genre with fewer usable seeds gets no mix
FY_GENRE_POOL = 60  # candidates cached per genre mix
FY_MIX_MIN = 10  # a genre mix with fewer tracks after read-time filtering is left out
FY_ALBUMS = 8
FY_ALBUM_POOL = 24  # albums cached
FY_ALBUM_FILL = 6  # 1-song albums only fill the list up to this many
FY_FRESH = timedelta(hours=12)
FY_FRESH_PARTIAL = timedelta(minutes=30)  # some seeds failed
FY_FRESH_EMPTY = timedelta(hours=1)  # no usable seed yet: new plays may give one soon
# Radio tracks that are another take of a song, not a song to recommend.
FY_JUNK_LABELS = {"live", "remix", "sped_up", "slowed", "fan_made", "leak", "mixtape"}
FY_FILLER = re.compile(r"\b(interlude|skit|intro|outro|bonus)\b", re.I)  # album filler, not a pick

_fy_tasks: dict[int, asyncio.Task[None]] = {}
_fy_failed_at: dict[int, float] = {}  # user id -> monotonic time of the last refresh where every seed failed


def _fy_key(user_id: int) -> str:
    return f"home:for-you:{user_id}"


def _read_key(key: str) -> tuple[dict, datetime] | None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        return (json.loads(row.value_json), _utc(row.fetched_at)) if row else None


def _name_key(name: str | None) -> str:
    return sa.key_of(primary_artist(name or ""))


@dataclass
class _Mine:
    """What the user already knows, keyed like Stats: song keys and artist keys of every played or
    liked track, plus the normalized name of every credited artist on them."""

    ident: sa.Identity
    metas: dict[str, sa.Meta]
    likes: list[str]  # liked track ids, newest first
    songs: set[str]
    artists: set[str]
    names: set[str]
    by_name: dict[str, str]  # normalized primary artist name -> artist key
    played_songs: set[str]  # song keys with at least one stream
    played_albums: set[str]  # album keys / album ids and "<album name key>|<artist key>" of streamed tracks

    def album_played(self, album: str | None, album_id: str | None, artist: str, artist_id: str | None) -> bool:
        if album_id and album_id in self.played_albums:
            return True
        name = sa.key_of(sa.strip_edition(album or ""))
        return bool(name) and f"{name}|{self.artist_key(artist, artist_id)}" in self.played_albums

    def artist_key(self, artist: str, artist_id: str | None) -> str:
        """The Stats artist key a track outside the user's library would get."""
        if artist_id and artist_id in self.ident.artists:
            return artist_id
        name = _name_key(artist)
        return self.by_name.get(name) or artist_id or f"name:{sa.norm(primary_artist(artist)) or name}"

    def song_key(self, t: s.Track) -> str:
        return f"{self.artist_key(t.artist, t.artist_id)}|{sa.song_title(t.title)}"

    def knows_artist(self, name: str, artist_id: str | None) -> bool:
        return self.artist_key(name, artist_id) in self.artists or _name_key(name) in self.names


def _mine(session: Session, user_id: int) -> _Mine:
    all_time = _per_track(session, user_id, period(days=0, from_=None, to=None, tz=0))
    likes = list(session.exec(
        select(Like.track_id).where(Like.user_id == user_id).order_by(col(Like.created_at).desc())).all())
    metas = _metas(session, list(set(all_time) | set(likes)))
    # Liked-only tracks weigh 0, so they never pick an artist's name or id (as in taste.build).
    ident = sa.build_identity(metas.values(), {tid: all_time[tid].streams if tid in all_time else 0 for tid in metas})
    songs: set[str] = set()
    artists: set[str] = set()
    names: set[str] = set()
    by_name: dict[str, str] = {}
    played_songs: set[str] = set()
    played_albums: set[str] = set()
    for tid, m in metas.items():
        if tid not in ident.artist_of:
            continue
        songs.add(ident.song_of[tid])
        artists.add(ident.artist_of[tid])
        by_name.setdefault(_name_key(m.artist), ident.artist_of[tid])
        names.update(sa.key_of(primary_artist(a)) for a in [m.artist, *sm.split_artists(m.artist)] if a)
        if tid in all_time and all_time[tid].streams:
            played_songs.add(ident.song_of[tid])
            if tid in ident.album_of:
                played_albums.add(ident.album_of[tid])
            if m.album_id:
                played_albums.add(m.album_id)
            if name := sa.key_of(sa.strip_edition(m.album or "")):
                played_albums.add(f"{name}|{ident.artist_of[tid]}")
    return _Mine(ident, metas, likes, songs, artists, names, by_name, played_songs, played_albums)


def _yt_video(track: s.Track | None) -> str | None:
    if track is None or track.source not in ("ytmusic", "youtube"):
        return None
    vid = track.video_id
    return vid if vid and not vid.startswith(RESOLVE_PREFIXES) and len(vid) == 11 else None


def _cached_import_video(track_id: str, track: s.Track | None) -> str | None:
    """The YouTube id a `spotify:` track resolves to, from the cached resolve answer only (the row
    is built as `spotify_enrich._yt_row` builds it). None when nothing is cached."""
    from . import imports  # late: that router imports most of the app

    if not track_id.startswith("spotify:"):
        return None
    row = None
    if (sp_id := spc.parse_id(track_id)) and (hit := external_cache.read_cache(f"spcat:track:{sp_id}", spc.TRACK_TTL)):
        row = imports._row_from_catalog(hit["v"]) if hit.get("v") else None
    if row is None and track is not None and track.source == "spotify":
        row = sm.CsvRow(track.title, track.artist, track.album, None)
    if row is None:
        return None
    cached = external_cache.read_cache(sm.cache_key(row, "full"), imports.CACHE_TTL)
    if not cached or not cached.get("match"):
        return None
    try:
        result = imports.MatchResult(
            s.Track.model_validate(cached["match"]), cached["confidence"],
            [s.Track.model_validate(t) for t in cached.get("alternatives") or []])
    except Exception:  # noqa: BLE001 - an unreadable cache row is a miss
        return None
    return _yt_video(imports.pick_match(row, result))


def _slug(genre: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", genre.lower()).strip("-")


def _seeds(user_id: int, genre_names: list[str] | None = None
           ) -> tuple[list[tuple[str, str]], list[tuple[str, list[tuple[str, str]]]], _Mine]:
    """([(YouTube video id, artist name)], [(genre, its seeds)], what the user knows): the most streamed
    songs of the last RECENT_DAYS and the newest liked songs, alternating, at most one per artist.
    Genre seeds are the first FY_GENRE_SEEDS of those (one per artist) whose artist's cached genres
    include the genre, for up to FY_GENRES of `genre_names` (best first) with at least
    FY_GENRE_MIN_SEEDS seeds. Ids and genres come from the DB and cache only."""
    with Session(get_engine()) as session:
        mine = _mine(session, user_id)
        recent = _per_track(session, user_id, period(days=RECENT_DAYS, from_=None, to=None, tz=0))
    ident = mine.ident
    tracks_of: defaultdict[str, list[str]] = defaultdict(list)
    for tid in mine.metas:
        if tid in ident.song_of:
            tracks_of[ident.song_of[tid]].append(tid)
    played: Counter[str] = Counter()
    for tid, agg in recent.items():
        if agg.streams and tid in ident.song_of:
            played[ident.song_of[tid]] += agg.streams
    top = [k for k, _n in sorted(played.items(), key=lambda kv: (-kv[1], kv[0]))]
    liked = list(dict.fromkeys(ident.song_of[t] for t in mine.likes if t in ident.song_of))
    order: list[str] = []
    for i in range(max(len(top), len(liked))):
        for k in (top[i] if i < len(top) else None, liked[i] if i < len(liked) else None):
            if k and k not in order:
                order.append(k)
    scan = order[:FY_SEED_SCAN]

    def video_of(song: str) -> str | None:
        rep = ident.song_track[song]
        for tid in [rep] + [t for t in tracks_of[song] if t != rep]:
            track = parse_track(mine.metas[tid].data)
            if video := _yt_video(track) or _cached_import_video(tid, track):
                return video
        return None

    out: list[tuple[str, str]] = []
    used: set[str] = set()
    for song in scan:
        artist = ident.artist_of[tracks_of[song][0]]
        if artist in used:
            continue
        if video := video_of(song):
            used.add(artist)
            out.append((video, ident.artists[artist].name))
            if len(out) >= FY_SEEDS:
                break

    wanted: list[str] = []  # top genres, one per slug
    for g in genre_names or []:
        if _slug(g) and all(_slug(g) != _slug(w) for w in wanted):
            wanted.append(g)
    per_genre: dict[str, list[tuple[str, str]]] = {g: [] for g in wanted}
    if wanted:
        names = list(dict.fromkeys(ident.artists[ident.artist_of[tracks_of[k][0]]].name for k in scan))
        hit = genres.cached(names)
        done: set[str] = set()  # artists already looked at (their first song with a video)
        for song in scan:
            artist = ident.artist_of[tracks_of[song][0]]
            if artist in done:
                continue
            name = ident.artists[artist].name
            need = [g for g in hit.get(sa.norm(name)) or [] if g in per_genre and len(per_genre[g]) < FY_GENRE_SEEDS]
            if not need:
                continue
            video = video_of(song)
            if not video:
                continue
            done.add(artist)
            for g in need:
                per_genre[g].append((video, name))
    genre_seeds = [(g, per_genre[g]) for g in wanted if len(per_genre[g]) >= FY_GENRE_MIN_SEEDS][:FY_GENRES]
    return out, genre_seeds, mine


def _is_song(t: s.Track) -> bool:
    """A YouTube Music song (not a video or an upload) in its studio version."""
    if t.source != "ytmusic" or not (t.album_id or t.album):
        return False
    return not (set(t.labels) & FY_JUNK_LABELS) and not sm.has_own_version(t.title) and not FY_FILLER.search(t.title)


async def _related(video_id: str) -> list[s.Track] | None:
    try:
        return await yt.related(video_id, FY_RELATED)
    except Exception as exc:  # noqa: BLE001 - one seed failing must not stop the others
        log.info("for you: radio of %s failed: %s", video_id, exc)
        return None


def _song_id(t: s.Track) -> str:
    """One song across ids, for candidates outside the library: artist name + song title."""
    return f"{_name_key(t.artist)}|{sa.song_title(t.title)}"


def _ranked(seeds: list[tuple[str, str]], results: dict[str, list[s.Track] | None], seed_ids: set[str],
            mine: _Mine) -> list[dict[str, Any]]:
    """Candidates from these seeds' radios: songs, not a seed, not played or liked; ranked by how many
    seeds returned them, then best position."""
    # One song can come back under several ids: merge by artist name + song title.
    pool: dict[str, dict[str, Any]] = {}
    for vid, because in seeds:
        hits: set[str] = set()
        for pos, t in enumerate(results.get(vid) or []):
            if t.video_id in seed_ids or not _is_song(t) or mine.song_key(t) in mine.songs:
                continue
            key = _song_id(t)
            if key in hits:
                continue
            hits.add(key)
            c = pool.setdefault(key, {"track": t, "seeds": 0, "pos": pos, "because": because})
            c["seeds"] += 1
            c["pos"] = min(c["pos"], pos)
    return sorted(pool.values(), key=lambda c: (-c["seeds"], c["pos"], c["track"].title.lower()))


def _capped(ranked: list[dict[str, Any]], size: int) -> list[dict[str, Any]]:
    """The cached pool of a mix: at most FY_POOL_PER_ARTIST per artist, `size` in all."""
    per_artist: Counter[str] = Counter()
    out: list[dict[str, Any]] = []
    for c in ranked:
        t: s.Track = c["track"]
        name = _name_key(t.artist)
        if per_artist[name] >= FY_POOL_PER_ARTIST:
            continue
        per_artist[name] += 1
        out.append({"track": t.model_dump(mode="json", by_alias=True), "because": c["because"]})
        if len(out) >= size:
            break
    return out


def _albums(seeds: list[tuple[str, str]], results: dict[str, list[s.Track] | None], seed_ids: set[str],
            mine: _Mine) -> list[dict[str, Any]]:
    """Albums of the radio songs the user has not streamed from, most distinct songs first, then
    most seeds; albums with 2+ songs first. Singles (the only song is the title track) are left out."""
    albums: dict[str, dict[str, Any]] = {}
    for vid, because in seeds:
        for pos, t in enumerate(results.get(vid) or []):
            if t.video_id in seed_ids or not _is_song(t) or not t.album_id or not t.album:
                continue
            a = albums.setdefault(t.album_id, {"track": t, "because": because, "songs": set(), "seeds": set(),
                                               "pos": pos, "played": False})
            a["played"] = a["played"] or mine.song_key(t) in mine.played_songs
            a["songs"].add(sa.song_title(t.title))
            a["seeds"].add(vid)
            if pos < a["pos"]:
                a.update(track=t, because=because, pos=pos)
    kept = []
    for aid, a in albums.items():
        t: s.Track = a["track"]
        if a["played"] or mine.album_played(t.album, aid, t.artist, t.artist_id):
            continue
        if a["songs"] == {sa.song_title(t.album or "")}:
            continue
        kept.append((aid, a))
    kept.sort(key=lambda kv: (len(kv[1]["songs"]) < 2, -len(kv[1]["songs"]), -len(kv[1]["seeds"]), kv[1]["pos"]))
    return [{
        "album": s.ForYouAlbum(album_id=aid, title=a["track"].album, artist=primary_artist(a["track"].artist),
                               artist_id=a["track"].artist_id, artwork_url=a["track"].artwork_url,
                               because=a["because"]).model_dump(by_alias=True),
        "songs": len(a["songs"]),
    } for aid, a in kept[:FY_ALBUM_POOL]]


async def refresh_for_you(user_id: int) -> None:
    """Read the radio of the user's seed songs and cache the ranked candidates, genre mixes, albums
    and artists. A seed shared by the main mix and genre mixes is read once."""
    from .. import taste  # late: taste reads Stats helpers from the routers

    profile = await run_db(taste.build, user_id)  # DB + genre cache only (no lookups scheduled)
    seeds, genre_seeds, mine = await run_db(_seeds, user_id, [g.name for g in profile.profile.genres])
    every = list(dict.fromkeys([*seeds, *(x for _g, gs in genre_seeds for x in gs)]))
    videos = list(dict.fromkeys(v for v, _a in every))
    slots = asyncio.Semaphore(FY_CONCURRENCY)

    async def one(video_id: str) -> list[s.Track] | None:
        async with slots:
            return await _related(video_id)

    results = dict(zip(videos, await asyncio.gather(*(one(v) for v in videos))))
    ok = sum(r is not None for r in results.values())
    if videos and ok == 0:
        _fy_failed_at[user_id] = time.monotonic()  # the old cache stays; polls stop until the cooldown ends
        return
    _fy_failed_at.pop(user_id, None)
    seed_ids = set(videos)
    ranked = _ranked(seeds, results, seed_ids, mine)

    artists: dict[str, dict[str, Any]] = {}  # artist id -> name, because, songs, first rank
    for i, c in enumerate(ranked):
        t: s.Track = c["track"]
        if t.artist_id and not mine.knows_artist(t.artist, t.artist_id):
            a = artists.setdefault(t.artist_id, {"name": primary_artist(t.artist), "because": c["because"], "n": 0, "first": i})
            a["n"] += 1
    top_artists = sorted(artists.items(), key=lambda kv: (-kv[1]["n"], kv[1]["first"]))[:FY_ARTIST_POOL]
    by_video: dict[str, str] = {}
    for v, a in every:
        by_video.setdefault(v, a)  # first seed artist named for a shared video
    value = {
        "tracks": _capped(ranked, FY_POOL),
        "mixes": [
            {"id": f"genre:{_slug(g)}", "genre": g, "tracks": _capped(_ranked(gs, results, seed_ids, mine), FY_GENRE_POOL)}
            for g, gs in genre_seeds
        ],
        "albums": _albums(list(by_video.items()), results, seed_ids, mine),
        "artists": [s.ForYouArtist(name=a["name"], artist_id=aid, because=a["because"]).model_dump(by_alias=True)
                    for aid, a in top_artists],
        "complete": ok == len(videos),
        "seeds": len(videos),
    }
    await run_db(external_cache.write_cache, _fy_key(user_id), value)


def _start_for_you(user_id: int) -> None:
    task = _fy_tasks.get(user_id)
    if task is not None and not task.done():
        return

    async def job() -> None:
        try:
            await refresh_for_you(user_id)
        except Exception:  # noqa: BLE001 - a background job must not die loudly
            log.exception("for you refresh failed")
        finally:
            _fy_tasks.pop(user_id, None)

    _fy_tasks[user_id] = asyncio.create_task(job())


def _for_you_view(user_id: int) -> tuple[bool, s.HomeForYou, dict | None, datetime | None]:
    """(has history, the cached pool filtered against what the user knows now, raw cache, fetched at)."""
    empty = s.HomeForYou(tracks=[], mixes=[], albums=[], artists=[], pending=False, updated_at=None)
    hit = _read_key(_fy_key(user_id))
    with Session(get_engine()) as session:
        mine = _mine(session, user_id)
    if not mine.metas:
        return False, empty, None, None
    if hit is None:
        return True, empty, None, None
    data, fetched = hit
    shown: set[str] = set()  # songs in an earlier mix: each song is in one mix only

    def pick(pool: list[dict[str, Any]]) -> list[s.Track]:
        tracks: list[s.Track] = []
        per_artist: Counter[str] = Counter()
        for c in pool:
            t = s.Track.model_validate(c["track"])
            key = mine.artist_key(t.artist, t.artist_id)
            if mine.song_key(t) in mine.songs or _song_id(t) in shown or per_artist[key] >= FY_PER_ARTIST:
                continue
            per_artist[key] += 1
            tracks.append(t)
            if len(tracks) >= FY_TRACKS:
                break
        shown.update(_song_id(t) for t in tracks)
        return tracks

    main = pick(data.get("tracks") or [])
    mixes = [s.ForYouMix(id="for-you", genre=None, tracks=main)]
    for m in data.get("mixes") or []:
        tracks = pick(m.get("tracks") or [])
        if len(tracks) >= FY_MIX_MIN:
            mixes.append(s.ForYouMix(id=m["id"], genre=m.get("genre"), tracks=tracks))
        else:
            shown.difference_update(_song_id(t) for t in tracks)  # a left-out mix frees its songs
    fresh = [(s.ForYouAlbum.model_validate(a["album"]), a.get("songs") or 0) for a in data.get("albums") or []]
    fresh = [(a, n) for a, n in fresh if not mine.album_played(a.title, a.album_id, a.artist, a.artist_id)]
    albums = [a for a, n in fresh if n >= 2][:FY_ALBUMS]
    if len(albums) < FY_ALBUM_FILL:
        albums += [a for a, n in fresh if n < 2][:FY_ALBUM_FILL - len(albums)]
    artists = [
        a for a in (s.ForYouArtist.model_validate(x) for x in data.get("artists") or [])
        if not mine.knows_artist(a.name, a.artist_id)
    ][:FY_ARTISTS]
    view = s.HomeForYou(tracks=main, mixes=mixes, albums=albums, artists=artists, pending=False, updated_at=iso(fetched))
    return True, view, data, fetched


@router.get("/for-you", response_model=s.HomeForYou)
async def for_you(user: CurrentUser) -> s.HomeForYou:
    history, view, data, fetched = await run_db(_for_you_view, user.id)
    if not history:  # nothing played or liked yet: nothing to seed from, nothing to wait for
        return view
    if data is not None and fetched is not None and "mixes" in data:  # an older cache shape is stale
        ttl = FY_FRESH_EMPTY if not data.get("seeds") else FY_FRESH if data.get("complete") else FY_FRESH_PARTIAL
        if datetime.now(timezone.utc) - fetched <= ttl:
            return view
    failed = _fy_failed_at.get(user.id)
    if failed is not None and time.monotonic() - failed < FAIL_COOLDOWN:
        return view
    _start_for_you(user.id)
    return view.model_copy(update={"pending": True})


# ---------------------------------------------------------------- dive in

DIVE_LIMIT = 12
DIVE_MAX_ALBUM_SONGS = 2  # albums with at most this many distinct songs streamed
DIVE_UNHEARD = 3  # ... and at least this many songs left, when the track count is known
DIVE_MIN_ARTIST_STREAMS = 3
DIVE_MAX_ARTIST_SONGS = 3
DIVE_SKIP_TOP_ARTISTS = 10  # the top artists shelf already shows these


def _album_track_count(album_id: str) -> int | None:
    """Tracks on an album, when a cached catalog listing knows (Spotify catalog albums only)."""
    sp_id = spc.parse_id(album_id)
    if not sp_id:
        return None
    hit = external_cache.read_cache(f"spcat:album:{sp_id}", spc.ALBUM_TTL)
    v = hit.get("v") if hit else None
    return len(v["tracks"]) if v and v.get("tracks") else None


def _dive_in(user_id: int) -> s.HomeDiveIn:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, period(days=0, from_=None, to=None, tz=0))
    album_songs: defaultdict[str, set[str]] = defaultdict(set)
    for tid, agg in ctx.all_time.items():
        if agg.streams and tid in ctx.ident.album_of:
            album_songs[ctx.ident.album_of[tid]].add(ctx.ident.song_of[tid])
    albums: list[s.DiveInAlbum] = []
    for k, _acc in sa.ranked(ctx.roll.albums, "streams", lambda k: ctx.ident.albums[k].title.lower()):
        a = ctx.ident.albums[k]
        n = len(album_songs.get(k, ()))
        if not a.album_id or not 1 <= n <= DIVE_MAX_ALBUM_SONGS:
            continue
        count = _album_track_count(a.album_id)
        if count is not None and count < n + DIVE_UNHEARD:
            continue
        # Track count unknown (YouTube albums): skip singles, i.e. "X - Single" or a release named after
        # the songs heard ("A / B" double singles included).
        if count is None:
            heard = [song.split("|", 1)[-1] for song in album_songs[k]]
            name = sa.song_title(a.title)
            if "- single" in a.title.lower() or any(h in name or name in h for h in heard):
                continue
        albums.append(s.DiveInAlbum(
            key=k, title=a.title, artist=ctx.ident.artists[a.artist_key].name, album_id=a.album_id,
            artwork_url=a.artwork_url, played_tracks=n, track_count=count))
        if len(albums) >= DIVE_LIMIT:
            break
    by_streams = sa.ranked(ctx.roll.artists, "streams", lambda k: ctx.ident.artists[k].name.lower())
    top = {k for k, _acc in by_streams[:DIVE_SKIP_TOP_ARTISTS]}
    artists = [
        s.DiveInArtist(key=k, name=a.name, artist_id=a.artist_id, artwork_url=a.artwork_url,
                       played_tracks=len(songs), streams=acc.streams)
        for k, acc in by_streams
        if k not in top and acc.streams >= DIVE_MIN_ARTIST_STREAMS
        and 1 <= len(songs := ctx.roll.artist_songs.get(k, set())) <= DIVE_MAX_ARTIST_SONGS
        and (a := ctx.ident.artists[k]).artist_id
    ][:DIVE_LIMIT]
    return s.HomeDiveIn(albums=albums, artists=artists)


@router.get("/dive-in", response_model=s.HomeDiveIn)
async def dive_in(user: CurrentUser) -> s.HomeDiveIn:
    return await run_db(_dive_in, user.id)
