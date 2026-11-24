"""Artwork, album and album id for imported Spotify tracks: from the Spotify catalog, else YouTube Music.

A history import only knows a song's title, artist and album name, so imported `spotify:` tracks
show blank tiles. This paced background job fills only what is missing; `id`, `videoId`, `source`
and every other field stay as they are, and user edits live in `track_overrides` and win at read
time. Tracks the user sees come first: in a playlist or liked, then live plays (newest first), then
the most played imports.

Two sources:
- Spotify (`GET tracks/{id}`; the batch endpoint answers 403 for development-mode apps) fills
  `artworkUrl`, `albumId` (`spotify:<albumId>`) and an empty `album`. Spotify banned this app for a
  day once, so it is used gently: ENRICH_PAUSE between calls, at most DAILY_CAP a day (counted in
  `external_cache`, so restarts do not reset it), and calls yield to user requests and stop on the
  first 429 (`spotify_catalog` keeps the Retry-After across restarts). A track Spotify does not
  know, or whose album has no artwork, is remembered (`spenrich:<trackId>`) for MISS_TTL.
- YouTube Music, while Spotify is rate limited or today's quota is spent: the resolve path's
  matcher (songs searches only, YT_PAUSE apart, the answer cached as resolve-on-play caches it)
  gives `artworkUrl` only when the match is one the resolve path accepts. No match is remembered
  (`ytart:<trackId>`) for YT_MISS_TTL; a failed search is not.

Other imported tracks with the same album and artist name take the same answer, so one lookup
covers an album. Progress is the database itself (tracks still without artwork), so a restart resumes.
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
from . import spotify_match as sm
from .db import get_engine, run_db
from .tracks_repo import fill_missing_artwork

log = logging.getLogger("bootleg.spotify_enrich")

ENRICH_DELAY = 120.0  # after startup, behind the artist credits
ENRICH_PAUSE = 5.0  # between Spotify lookups: the app's own searches share the same rate limit
DAILY_CAP = 1000  # Spotify lookups per UTC day
DAY_PREFIX = "spenrich-day:"
BATCH = 200  # tracks read per query
MAX_ERRORS = 3  # lookups failing in a row end a pass; the runner backs off and tries again
ERROR_BACKOFF = 60.0  # first wait after a failed pass; doubles up to MAX_BACKOFF
MAX_BACKOFF = 30 * 60.0
MISS_TTL = timedelta(days=90)
MISS_PREFIX = "spenrich:"
YT_FALLBACK = True  # tests turn this off (it would reach YouTube)
YT_PAUSE = 3.0  # between YouTube Music searches (cached answers do not wait)
YT_MISS_TTL = timedelta(days=30)
YT_MISS_PREFIX = "ytart:"
LIVE_RECENT = "datetime('now', '-90 days')"
_task: asyncio.Task[int] | None = None
_wake: asyncio.Event | None = None


def _pending(limit: int, after: set[str], miss_prefix: str = MISS_PREFIX, miss_ttl: timedelta = MISS_TTL,
             catalog_only: bool = True) -> list[str]:
    """Imported `spotify:` track ids still without artwork and not remembered as misses under
    `miss_prefix`. Order: in a playlist or liked, then played live recently (newest first), then
    most played. `catalog_only`: only `spotify:<22 base62>` ids (the ones Spotify can look up)."""
    cutoff = datetime.now(timezone.utc) - miss_ttl
    with Session(get_engine()) as session:
        rows = session.execute(text(
            "SELECT t.id FROM tracks t LEFT JOIN history h ON h.track_id = t.id "
            "WHERE t.id LIKE 'spotify:%' AND json_extract(t.data, '$.artworkUrl') IS NULL "
            + ("AND length(t.id) = 30 " if catalog_only else "") +
            "AND NOT EXISTS (SELECT 1 FROM external_cache c WHERE c.key = :p || substr(t.id, 9) "
            "AND c.fetched_at > :cutoff) "
            "GROUP BY t.id ORDER BY "
            "(EXISTS (SELECT 1 FROM playlist_entries pe WHERE pe.track_id = t.id) "
            " OR EXISTS (SELECT 1 FROM likes l WHERE l.track_id = t.id)) DESC, "
            f"MAX(CASE WHEN h.source IS NULL AND h.played_at > {LIVE_RECENT} THEN h.played_at END) IS NULL, "
            f"MAX(CASE WHEN h.source IS NULL AND h.played_at > {LIVE_RECENT} THEN h.played_at END) DESC, "
            "COUNT(h.id) DESC, t.id LIMIT :n"
        ), {"p": miss_prefix, "cutoff": cutoff.strftime("%Y-%m-%d %H:%M:%S.%f"), "n": limit + len(after)}).all()
    ok = spc.parse_id if catalog_only else (lambda _i: True)
    return [r[0] for r in rows if ok(r[0]) and r[0] not in after][:limit]


_FILL = (
    "UPDATE tracks SET data = json_set(data, "
    "'$.artworkUrl', COALESCE(json_extract(data, '$.artworkUrl'), :art), "
    "'$.albumId', COALESCE(json_extract(data, '$.albumId'), :album_id), "
    "'$.album', COALESCE(NULLIF(json_extract(data, '$.album'), ''), :album)) "
)
# Other imported tracks without artwork on the same album (by name) by the same artist as :id.
_SAME_ALBUM = (
    "WHERE id LIKE 'spotify:%' AND id != :id AND json_extract(data, '$.artworkUrl') IS NULL "
    "AND lower(json_extract(data, '$.album')) = lower(:album) "
    "AND json_extract(data, '$.artist') = (SELECT json_extract(data, '$.artist') FROM tracks WHERE id = :id) "
    "AND lower((SELECT json_extract(data, '$.album') FROM tracks WHERE id = :id)) = lower(:album) "
)


def _fill(track_id: str, art: str | None, album_id: str | None, album: str | None, total: int) -> list[str]:
    """Fill the missing fields of `track_id`, and of other imported tracks with no artwork whose
    album and artist name equal its own and Spotify's album name (only for a release of more than one
    track). Returns the ids changed."""
    params = {"id": track_id, "art": art, "album_id": album_id, "album": album or None}
    with Session(get_engine()) as session:
        ids = list(session.execute(text(_FILL + "WHERE id = :id RETURNING id"), params).scalars())
        if album and (art or album_id) and total > 1:  # a single has no other tracks to share it
            ids += session.execute(text(_FILL + _SAME_ALBUM + "RETURNING id"), params).scalars().all()
        session.commit()
    return ids


def _fill_art(track_id: str, art: str, album: str | None) -> list[str]:
    """Artwork only, on `track_id` and (when `album` is the stored album name) its album mates."""
    with Session(get_engine()) as session:
        ids = fill_missing_artwork(session, [track_id], art)
        if album:
            mates = session.execute(text("SELECT id FROM tracks " + _SAME_ALBUM),
                                    {"id": track_id, "album": album}).scalars().all()
            ids += fill_missing_artwork(session, mates, art)
    return ids


def _day_key() -> str:
    return DAY_PREFIX + datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _lookups_today() -> int:
    hit = external_cache.read_cache(_day_key(), timedelta(days=2))
    return int((hit or {}).get("n") or 0)


def _count_lookup() -> int:
    n = _lookups_today() + 1
    external_cache.write_cache(_day_key(), {"n": n})
    return n


def _seconds_to_tomorrow() -> float:
    now = datetime.now(timezone.utc)
    tomorrow = (now + timedelta(days=1)).replace(hour=0, minute=0, second=5, microsecond=0)
    return (tomorrow - now).total_seconds()


async def spotify_wait() -> float:
    """Seconds before the Spotify pass may run again: a rate limit, or today's quota spent."""
    await spc.load_pause()
    limited = spc.limited_for()
    if limited > 0:
        return limited
    return _seconds_to_tomorrow() if await run_db(_lookups_today) >= DAILY_CAP else 0.0


async def _enrich_one(track_id: str) -> list[str]:
    """One Spotify lookup; returns the ids changed. Raises SpotifyError (nothing remembered then)."""
    sid = track_id[len(spc.PREFIX):]
    await run_db(_count_lookup)
    with spc.background():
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
    paused: bool = False  # stopped for a rate limit or the daily quota (Spotify), or Spotify is back (YouTube)


async def enrich_pass(pause: float | None = None, max_lookups: int | None = None) -> Pass:
    """Look up imported tracks without artwork on Spotify, most visible first, until none is left
    (or `max_lookups`). Stops at once on a rate limit or the daily quota, and after MAX_ERRORS other
    failures in a row. Never raises."""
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
                if await spotify_wait() > 0:
                    out.paused = True
                    return out
                while (grace := spc.background_paused_for()) > 0 and spc.limited_for() == 0:
                    await asyncio.sleep(grace)  # a user is browsing: their requests go first
                tried.add(track_id)
                out.lookups += 1
                try:
                    filled = await _enrich_one(track_id)
                    out.enriched += len(filled)
                    tried.update(filled)
                    errors = 0
                except spc.SpotifyPaused as exc:
                    log.info("spotify enrich paused: %s", exc)
                    out.paused = True
                    return out
                except Exception as exc:  # noqa: BLE001 - Spotify down or erroring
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


# ---------------------------------------------------------------- YouTube Music fallback


async def _yt_row(track_id: str) -> sm.CsvRow | None:
    """What the resolve path searches for `track_id`, without calling Spotify: an album page's
    cached listing, else the stored imported title / artist / album."""
    from .routers import imports  # late: that router imports this module

    sp_id = spc.parse_id(track_id)
    listed = await spc.cached_track(sp_id) if sp_id else None
    if listed:
        return imports._row_from_catalog(listed)
    track = await run_db(imports._imported_track, track_id)
    if track is None or track.source != "spotify":
        return None
    return sm.CsvRow(track.title, track.artist, track.album, None)


async def _yt_match(row: sm.CsvRow) -> tuple[s.Track | None, bool, bool]:
    """(accepted match, searched, failed). A cached resolve answer is used as is. Otherwise only
    the songs searches run; a confident song is cached as the resolve path would cache it."""
    from .routers import imports

    cached = await imports.cached_match(row)
    if cached is not None:
        return imports.pick_match(row, cached), False, False
    result, failed = await imports.cascade(row, "songs")
    best = imports.pick_match(row, result)
    if best and not failed and not row.isrc and result.confidence >= sm.STOP_THRESHOLD:
        # The full cascade stops at this same answer (no ISRC search first): play reuses it.
        await run_db(external_cache.write_cache, sm.cache_key(row, "full"), {
            "match": result.match.model_dump(mode="json") if result.match else None,
            "confidence": result.confidence,
            "alternatives": [t.model_dump(mode="json") for t in result.alternatives],
        })
    return best, True, failed


async def yt_enrich_one(track_id: str) -> tuple[list[str], bool, bool]:
    """Artwork for one track from its YouTube Music match: (ids changed, searched, failed)."""
    row = await _yt_row(track_id)
    if row is None:
        await run_db(external_cache.write_cache, YT_MISS_PREFIX + track_id[len(spc.PREFIX):], {"miss": "no source"})
        return [], False, False
    best, searched, failed = await _yt_match(row)
    if best is None or not best.artwork_url:
        if not failed:
            await run_db(external_cache.write_cache, YT_MISS_PREFIX + track_id[len(spc.PREFIX):], {"miss": "no match"})
        return [], searched, failed
    same_album = bool(row.album and best.album and sm.normalize(sm.clean_title(row.album))
                      == sm.normalize(sm.clean_title(best.album)))
    ids = await run_db(_fill_art, track_id, best.artwork_url, row.album if same_album else None)
    return ids, searched, failed


async def yt_pass(pause: float | None = None, max_lookups: int | None = None, until_spotify: bool = True) -> Pass:
    """Fill artwork from YouTube Music matches, most visible first, until none is left (or
    `max_lookups`, or Spotify can run again when `until_spotify`). Stops after MAX_ERRORS failed
    searches in a row. Never raises."""
    out = Pass()
    errors = 0
    tried: set[str] = set()
    try:
        while True:
            batch = await run_db(_pending, BATCH, tried, YT_MISS_PREFIX, YT_MISS_TTL, False)
            if not batch:
                out.done = True
                break
            for track_id in batch:
                if max_lookups is not None and out.lookups >= max_lookups:
                    return out
                if track_id in tried:
                    continue
                if until_spotify and spc.enabled() and await spotify_wait() == 0:
                    out.paused = True
                    return out
                tried.add(track_id)
                out.lookups += 1
                try:
                    filled, searched, failed = await yt_enrich_one(track_id)
                except Exception as exc:  # noqa: BLE001 - one track must not stop the pass
                    filled, searched, failed = [], True, True
                    log.warning("youtube artwork %s failed: %s", track_id, str(exc)[:200] or type(exc).__name__)
                out.enriched += len(filled)
                tried.update(filled)
                if failed:
                    errors += 1
                    out.errors += 1
                    if errors >= MAX_ERRORS:
                        out.failed = True
                        return out
                else:
                    errors = 0
                if out.lookups % 200 == 0:
                    log.info("youtube artwork: %d lookups, %d tracks filled so far", out.lookups, out.enriched)
                if searched:
                    await asyncio.sleep(YT_PAUSE if pause is None else pause)
    except Exception as exc:  # noqa: BLE001 - best effort
        log.warning("youtube artwork stopped: %s", exc)
        out.failed = True
    finally:
        if out.enriched:
            log.info("filled artwork from YouTube Music on %d imported Spotify tracks", out.enriched)
    return out


async def _run(delay: float, wake: asyncio.Event) -> int:
    """Spotify passes while Spotify may be called, YouTube Music passes while it may not (and for
    what Spotify could not fill), until no track is left. Backs off while a source fails; a new
    import (`wake`) starts both over."""
    total = 0
    backoff = ERROR_BACKOFF
    wait = delay
    spotify_done, yt_done = False, not YT_FALLBACK
    while True:
        if wait > 0:
            try:
                await asyncio.wait_for(wake.wait(), wait)
            except asyncio.TimeoutError:
                pass
        if wake.is_set():
            spotify_done, yt_done = False, not YT_FALLBACK
        wake.clear()
        if not spc.enabled():
            return total
        spotify_in = 0.0 if spotify_done else await spotify_wait()
        if not spotify_done and spotify_in == 0:
            result = await enrich_pass()
            spotify_done = result.done
        elif not yt_done:
            result = await yt_pass(until_spotify=not spotify_done)
            yt_done = result.done
        elif not spotify_done:
            wait = spotify_in + 1
            continue
        else:
            return total
        total += result.enriched
        if result.failed:
            wait, backoff = backoff, min(backoff * 2, MAX_BACKOFF)
            continue
        backoff = ERROR_BACKOFF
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
