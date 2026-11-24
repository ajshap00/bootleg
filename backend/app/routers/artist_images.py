"""Artist pictures by id, for lists that show many artists at once (home)."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, col, select

from .. import schemas as s
from .. import spotify_catalog as spc
from .. import spotify_search as ss
from .. import youtube_service as yt
from ..auth import current_user
from ..db import get_engine, run_db
from ..errors import ApiError
from ..external_cache import write_many
from ..models import ExternalCache
from . import catalog

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
log = logging.getLogger("bootleg.artist_images")

MAX_IDS = 40
HIT_TTL = timedelta(days=30)
MISS_TTL = timedelta(days=1)  # no picture, or not an artist: ask YouTube again tomorrow
FETCH_CONCURRENCY = 4
FETCH_TIMEOUT = 8.0
KEY = "artist-img:"
# YouTube channel ids are looked up directly, Spotify catalog artists through the YT artist of the
# same name; any other id (custom, imported) answers null.
_YT_ID = re.compile(r"UC[A-Za-z0-9_-]{10,40}")


def _fetchable(browse_id: str) -> bool:
    return bool(_YT_ID.fullmatch(browse_id)) or spc.parse_id(browse_id) is not None


def _read_cached(ids: list[str]) -> dict[str, str | None]:
    """Cached answers still fresh: a picture for HIT_TTL, a miss (None) for MISS_TTL."""
    now = time.time()
    out: dict[str, str | None] = {}
    with Session(get_engine()) as session:
        rows = session.exec(select(ExternalCache).where(col(ExternalCache.key).in_([KEY + i for i in ids]))).all()
    for row in rows:
        try:
            value = json.loads(row.value_json)
            url, at = value["v"], float(value["at"])
        except (ValueError, KeyError, TypeError):
            continue
        if now - at <= (HIT_TTL if url else MISS_TTL).total_seconds():
            out[row.key.removeprefix(KEY)] = url
    return out


def _from_pages(browse_id: str) -> str | None:
    """The picture of an artist page already in memory (served recently)."""
    page = catalog.artist_cache.get(browse_id) or catalog.last_artist_pages.get(browse_id)
    return page.artwork_url if page is not None else None


class _Transient(Exception):
    """A lookup that failed for a reason worth retrying soon: never cached."""


async def _fetch(browse_id: str) -> str | None:
    """The artist's square picture (proxied), or None when YouTube has none for this id."""
    if browse_id.startswith(spc.PREFIX):
        try:
            yt_id = await asyncio.wait_for(ss.youtube_artist_id(browse_id), FETCH_TIMEOUT)
        except (spc.SpotifyError, yt.ExtractionError, asyncio.TimeoutError) as exc:
            raise _Transient from exc
        if not yt_id:
            return None
        if (known := _from_pages(yt_id)) is not None:
            return known
        browse_id = yt_id
    try:
        raw, _ = await asyncio.wait_for(
            yt._call("Artist lookup failed", yt._artist_or_channel_blocking, browse_id), FETCH_TIMEOUT)
    except ApiError as exc:
        if exc.status_code == 404:  # not an artist or channel page
            return None
        raise _Transient from exc
    except (yt.ExtractionError, asyncio.TimeoutError) as exc:
        raise _Transient from exc
    return yt._square_from_banner(raw.get("thumbnails"))


@router.get("/artist-images")
async def artist_images(ids: str = Query(max_length=MAX_IDS * 64)) -> dict[str, dict[str, str | None]]:
    """`{"images": {id: artwork URL or null}}` for up to MAX_IDS comma-separated artist ids."""
    wanted = list(dict.fromkeys(i.strip() for i in ids.split(",") if i.strip()))
    if len(wanted) > MAX_IDS:
        raise ApiError(422, f"at most {MAX_IDS} ids")
    images: dict[str, str | None] = {i: None for i in wanted}
    fetchable = [i for i in wanted if _fetchable(i)]
    todo = []
    for i in fetchable:
        if (url := _from_pages(i)) is not None:
            images[i] = url
        else:
            todo.append(i)
    cached = await run_db(_read_cached, todo) if todo else {}
    images.update(cached)
    todo = [i for i in todo if i not in cached]

    gate = asyncio.Semaphore(FETCH_CONCURRENCY)

    async def one(browse_id: str) -> tuple[str, str | None, bool]:
        async with gate:
            try:
                return browse_id, await _fetch(browse_id), True
            except _Transient:
                log.info("artist picture lookup failed for %s", browse_id)
                return browse_id, None, False

    fresh = await asyncio.gather(*(one(i) for i in todo))
    now = time.time()
    remember = {KEY + i: {"v": url, "at": now} for i, url, ok in fresh if ok}
    if remember:
        await run_db(write_many, remember)
    images.update({i: url for i, url, _ in fresh})
    return {"images": {i: s.served_artwork(url) for i, url in images.items()}}
