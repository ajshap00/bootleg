"""Artwork, album and album id for imported Spotify tracks, from the Spotify catalog.

A history import only knows a song's title, artist and album name, so imported `spotify:<trackId>`
tracks show blank tiles. This paced background job looks each one up (`GET tracks/{id}`: the batch
endpoint answers 403 for development-mode apps) and fills only what is missing: `artworkUrl`,
`albumId` (`spotify:<albumId>`, the catalog album page) and an empty `album`. `id`, `videoId`,
`source` and every other field stay as they are; user edits live in `track_overrides` and win at
read time. Other imported tracks with the same album and artist name take the same album answer,
so one lookup covers an album.

Progress is the database itself (imported tracks still without artwork), so a restart resumes.
A track Spotify does not know, or whose album has no artwork, is remembered in `external_cache`
(`spenrich:<trackId>`) and skipped for MISS_TTL. Spotify errors are never remembered: the runner
backs off and tries again, and waits out a long Retry-After.
"""
from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import text
from sqlmodel import Session

from . import external_cache
from . import schemas as s
from . import spotify_catalog as spc
from .db import get_engine, run_db

log = logging.getLogger("bootleg.spotify_enrich")

ENRICH_DELAY = 120.0  # after startup, behind the artist credits
ENRICH_PAUSE = 1.0  # between Spotify lookups: the app's searches share the same rate limit
BATCH = 200  # tracks read per query
MAX_ERRORS = 3  # lookups failing in a row end a pass; the runner backs off and tries again
ERROR_BACKOFF = 60.0  # first wait after a failed pass; doubles up to MAX_BACKOFF
MAX_BACKOFF = 30 * 60.0
MISS_TTL = timedelta(days=90)
MISS_PREFIX = "spenrich:"
_task: asyncio.Task[int] | None = None
_wake: asyncio.Event | None = None


def _pending(limit: int, after: set[str]) -> list[str]:
    """Imported catalog track ids still without artwork and not remembered as misses, most played first."""
    cutoff = datetime.now(timezone.utc) - MISS_TTL
    with Session(get_engine()) as session:
        rows = session.execute(text(
            "SELECT t.id FROM tracks t LEFT JOIN history h ON h.track_id = t.id "
            "WHERE t.id LIKE 'spotify:%' AND length(t.id) = 30 AND json_extract(t.data, '$.artworkUrl') IS NULL "
            "AND NOT EXISTS (SELECT 1 FROM external_cache c WHERE c.key = :p || substr(t.id, 9) "
            "AND c.fetched_at > :cutoff) "
            "GROUP BY t.id ORDER BY COUNT(h.id) DESC LIMIT :n"
        ), {"p": MISS_PREFIX, "cutoff": cutoff.strftime("%Y-%m-%d %H:%M:%S.%f"), "n": limit + len(after)}).all()
    return [r[0] for r in rows if spc.parse_id(r[0]) and r[0] not in after][:limit]


_FILL = (
    "UPDATE tracks SET data = json_set(data, "
    "'$.artworkUrl', COALESCE(json_extract(data, '$.artworkUrl'), :art), "
    "'$.albumId', COALESCE(json_extract(data, '$.albumId'), :album_id), "
    "'$.album', COALESCE(NULLIF(json_extract(data, '$.album'), ''), :album)) "
)


def _fill(track_id: str, art: str | None, album_id: str | None, album: str | None, total: int) -> list[str]:
    """Fill the missing fields of `track_id`, and of other imported tracks with no artwork whose
    album and artist name equal its own and Spotify's album name (only for a release of more than one
    track). Returns the ids changed."""
    params = {"id": track_id, "art": art, "album_id": album_id, "album": album or None}
    with Session(get_engine()) as session:
        ids = list(session.execute(text(_FILL + "WHERE id = :id RETURNING id"), params).scalars())
        if album and (art or album_id) and total > 1:  # a single has no other tracks to share it
            ids += session.execute(text(
                _FILL + "WHERE id LIKE 'spotify:%' AND id != :id AND json_extract(data, '$.artworkUrl') IS NULL "
                "AND lower(json_extract(data, '$.album')) = lower(:album) "
                "AND json_extract(data, '$.artist') = "
                "(SELECT json_extract(data, '$.artist') FROM tracks WHERE id = :id) "
                "AND lower((SELECT json_extract(data, '$.album') FROM tracks WHERE id = :id)) = lower(:album) "
                "RETURNING id"
            ), params).scalars().all()
        session.commit()
    return ids


async def _enrich_one(track_id: str) -> list[str]:
    """One Spotify lookup; returns the ids changed. Raises SpotifyError (nothing remembered then)."""
    sid = track_id[len(spc.PREFIX):]
    t = await spc._get(f"tracks/{sid}")
    if not t.get("id"):
        await run_db(external_cache.write_cache, MISS_PREFIX + sid, {"miss": "unknown"})
        return []
    album = t.get("album") or {}
    art = s.proxy_url(spc._art(album.get("images")))
    album_id = f"{spc.PREFIX}{album['id']}" if album.get("id") else None
    # Keyed on the requested id: with a market, Spotify may answer with a relinked track.
    ids = await run_db(_fill, track_id, art, album_id, album.get("name"), int(album.get("total_tracks") or 0))
    writes = {f"spcat:track-full:{sid}": {"v": spc._track_row({**t, "id": sid}, album)}}  # resolve-on-play
    if not art:
        writes[MISS_PREFIX + sid] = {"miss": "no artwork"}
    await run_db(external_cache.write_many, writes)
    return ids


@dataclass
class Pass:
    enriched: int = 0  # tracks changed
    lookups: int = 0
    errors: int = 0
    failed: bool = False
    done: bool = False  # nothing left to look up


async def enrich_pass(pause: float | None = None, max_lookups: int | None = None) -> Pass:
    """Look up imported tracks without artwork, most played first, until none is left (or
    `max_lookups`). Stops after MAX_ERRORS failures in a row. Never raises."""
    out = Pass()
    errors = 0
    tried: set[str] = set()  # this pass: looked up, or filled from another track's answer
    try:
        while True:
            batch = await run_db(_pending, BATCH, tried)
            if not batch:
                out.done = True
                break
            for track_id in batch:
                if max_lookups is not None and out.lookups >= max_lookups:
                    return out
                if track_id in tried:
                    continue
                tried.add(track_id)
                out.lookups += 1
                try:
                    filled = await _enrich_one(track_id)
                    out.enriched += len(filled)
                    tried.update(filled)
                    errors = 0
                except Exception as exc:  # noqa: BLE001 - Spotify down, throttled or paused
                    errors += 1
                    out.errors += 1
                    log.warning("spotify enrich %s failed: %s", track_id, str(exc)[:200] or type(exc).__name__)
                    if errors >= MAX_ERRORS:
                        out.failed = True
                        return out
                if out.lookups % 200 == 0:
                    log.info("spotify enrich: %d lookups, %d tracks filled so far", out.lookups, out.enriched)
                await asyncio.sleep(ENRICH_PAUSE if pause is None else pause)
    except Exception as exc:  # noqa: BLE001 - best effort
        log.warning("spotify enrich stopped: %s", exc)
        out.failed = True
    finally:
        if out.enriched:
            log.info("filled artwork / album on %d imported Spotify tracks", out.enriched)
    return out


async def _run(delay: float, wake: asyncio.Event) -> int:
    """Passes until no imported track is left to look up; sleeps until `wake` (a new import) only
    while waiting out errors. Backs off while Spotify fails, and waits out a long Retry-After."""
    total = 0
    backoff = ERROR_BACKOFF
    wait = delay
    while True:
        if wait > 0:
            try:
                await asyncio.wait_for(wake.wait(), wait)
            except asyncio.TimeoutError:
                pass
        wake.clear()
        if not spc.enabled():
            return total
        result = await enrich_pass()
        total += result.enriched
        if result.failed or result.errors:
            paused = spc._paused_until - time.monotonic()  # a long Retry-After pauses every Spotify call
            wait, backoff = max(backoff, paused + 1), min(backoff * 2, MAX_BACKOFF)
            continue
        backoff = ERROR_BACKOFF
        if result.done and not wake.is_set():
            return total
        wait = 0.0


def schedule_enrich(delay: float = 0.0) -> None:
    """Single-flight: a runner already running or waiting is woken instead of starting another.
    No-op while Spotify is not configured."""
    global _task, _wake
    if not spc.enabled():
        return
    if _task is not None and not _task.done() and _task.get_loop() is asyncio.get_running_loop():
        if _wake is not None:
            _wake.set()
        return
    _wake = asyncio.Event()
    _task = asyncio.create_task(_run(delay, _wake))


def cancel_enrich() -> None:
    if _task is not None:
        _task.cancel()
