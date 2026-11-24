"""Artist genres from MusicBrainz, looked up in the background and read cache-only by stats.

An artist name maps to an MBID with `musicbrainz.find_artist` (one exact normalized-name match
with score >= 90, as the unofficial-releases lookup does), then `artist/{mbid}?inc=genres+tags`
gives its genres. MusicBrainz `genres` are already the tags that are on MB's curated genre list,
so free-form tags ("seen live", "favourite") never get in; the top 3 by vote count are kept.
Results, misses included (no MBID, no genres: an empty list), are cached 30 days per
normalized name in `ExternalCache` (`genres:artist:<norm(name)>`).

Request paths only call `cached()` (one batched read) and `schedule()`: lookups run on one
sequential background worker behind the MusicBrainz 1 req/s gate (about 2 calls per artist),
from a bounded queue, with a per-process lookup cap.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from sqlmodel import Session, col, select

from . import musicbrainz as mb
from .db import get_engine, run_db
from .external_cache import write_cache
from .models import ExternalCache
from .unofficial_match import norm

log = logging.getLogger("bootleg.genres")

TTL = timedelta(days=30)
TOP_GENRES = 3
MAX_QUEUE = 100
MAX_LOOKUPS = int(os.environ.get("BOOTLEG_GENRE_LOOKUPS", "1000"))  # artists per process start
ERROR_PAUSE = 60.0  # after a MusicBrainz outage, before the next lookup

_state: tuple[asyncio.AbstractEventLoop, asyncio.Queue[str]] | None = None
_pending: set[str] = set()  # normalized names queued or being looked up
_names: dict[str, str] = {}  # normalized -> display name to search for
_worker: asyncio.Task[None] | None = None
_lookups = 0


def cache_key(name: str) -> str:
    return f"genres:artist:{norm(name)}"


def pick_genres(artist: dict[str, Any]) -> list[str]:
    """Top genres (lowercase) of a MusicBrainz artist response, most votes first."""
    rows = [g for g in artist.get("genres") or [] if g.get("name") and int(g.get("count") or 0) > 0]
    rows.sort(key=lambda g: (-int(g.get("count") or 0), g["name"].lower()))
    out: list[str] = []
    for g in rows:
        name = g["name"].strip().lower()
        if name not in out:
            out.append(name)
    return out[:TOP_GENRES]


def cached(names: list[str]) -> dict[str, list[str] | None]:
    """Sync, cache-only: `norm(name)` -> genres ([] = looked up, none found), None when not cached."""
    keys = {cache_key(n): norm(n) for n in names if norm(n)}
    out: dict[str, list[str] | None] = {k: None for k in keys.values()}
    todo = list(keys)
    now = datetime.now(timezone.utc)
    with Session(get_engine()) as session:
        for i in range(0, len(todo), 500):
            for row in session.exec(select(ExternalCache).where(col(ExternalCache.key).in_(todo[i:i + 500]))).all():
                fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
                if now - fetched <= TTL:
                    out[keys[row.key]] = list(json.loads(row.value_json).get("v") or [])
    return out


async def _lookup(client: httpx.AsyncClient, name: str) -> list[str]:
    """Network: name -> MBID -> genres. Raises MusicBrainzError when MusicBrainz is down."""
    mbid = await mb.find_artist(client, name)
    if not mbid:
        return []
    return pick_genres(await mb.artist_genres(client, mbid))


def _queue() -> asyncio.Queue[str]:
    global _state
    loop = asyncio.get_running_loop()
    if _state is None or _state[0] is not loop:
        _state = (loop, asyncio.Queue(MAX_QUEUE))
        _pending.clear()
    return _state[1]


async def _work(queue: asyncio.Queue[str], names: dict[str, str]) -> None:
    global _lookups
    with mb.background():  # user requests (artist pages) go first
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            while not queue.empty():
                key = queue.get_nowait()
                name = names.pop(key, key)
                try:
                    if _lookups >= MAX_LOOKUPS:
                        continue
                    _lookups += 1
                    genres = await _lookup(client, name)
                    await run_db(write_cache, cache_key(name), {"v": genres})
                except mb.MusicBrainzError as exc:
                    log.warning("genre lookup for %r failed: %s", name, exc)
                    await asyncio.sleep(ERROR_PAUSE)
                except Exception as exc:  # noqa: BLE001 - best effort, never kill the worker
                    log.warning("genre lookup for %r failed: %s", name, exc)
                finally:
                    _pending.discard(key)


def schedule(names: list[str]) -> set[str]:
    """Queue background lookups for these artist names (call from the event loop, after a
    cache read found them missing). Returns the normalized names still pending."""
    global _worker
    queue = _queue()
    for name in names:
        key = norm(name)
        if not key or key in _pending or _lookups + len(_pending) >= MAX_LOOKUPS:
            continue
        try:
            queue.put_nowait(key)
        except asyncio.QueueFull:
            break
        _pending.add(key)
        _names[key] = name
    if _pending and (_worker is None or _worker.done()):
        _worker = asyncio.create_task(_work(queue, _names))
    return {norm(n) for n in names} & _pending


def cancel() -> None:
    if _worker is not None:
        _worker.cancel()
