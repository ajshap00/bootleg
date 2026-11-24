"""Stand-in uploads for age-restricted YouTube videos.

Without an account an age-gated video never plays, so `find` looks for another upload of the
same recording: YT Music songs, then YouTube videos, then SoundCloud. The first acceptable
candidate that resolves wins. Mappings live in `ExternalCache` (hits 30 days, misses 1 day) with
an in-memory copy in front, so later plays skip the search.
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx
from sqlmodel import Session

from . import schemas as s
from . import soundcloud_service as sc
from . import spotify_match as sm
from . import youtube_service
from .cache import BoundedDict
from .db import get_engine, run_db
from .external_cache import delete_cache, read_cache, write_cache
from .models import TrackRow
from .titles import clean_title, primary_artist
from .tracks_repo import row_to_track
from .youtube_service import AgeRestrictedError, ExtractionError

log = logging.getLogger("bootleg.stand_in")

HIT_TTL = timedelta(days=30)
MISS_TTL = timedelta(days=1)
RETRY_SECONDS = 300  # a search that errored (not a clean miss) is retried after this, never sooner
DURATION_TOLERANCE = 7.0
TITLE_MIN = 0.95  # spotify_match title similarity: the same normalized title, not a lookalike
TRIES_PER_SOURCE = 3  # acceptable candidates resolved per source before moving on
_HIT_KEY = "stand-in:"
_MISS_KEY = "stand-in-miss:"
# Labels (titles.detect_labels) that mark a different recording than the studio song.
_VERSION_LABELS = {"live", "remix", "sped_up", "slowed", "fan_made"}

# original id -> (stand-in row, or None for "none found"; valid until). Loop-only.
_known: BoundedDict[str, tuple[dict[str, Any] | None, float]] = BoundedDict(4096)
_inflight: dict[str, asyncio.Future[dict[str, Any] | None]] = {}


def remembered(video_id: str) -> tuple[bool, str | None]:
    """(known, stand-in id) from memory only: (True, None) is a remembered miss."""
    entry = _known.get(video_id)
    if entry is None or entry[1] <= time.time():
        _known.pop(video_id, None)
        return False, None
    return True, entry[0]["id"] if entry[0] else None


async def drop(video_id: str) -> None:
    """Forget a mapping whose stand-in stopped resolving; the next play searches again."""
    _known.pop(video_id, None)
    await run_db(delete_cache, _HIT_KEY + video_id)


def accept(source: sm.CsvRow, track: s.Track) -> str | None:
    """None when `track` is the same recording as `source`; else the reason it is rejected."""
    names = f"{track.title} {track.original_title or ''}"
    if (sm.version_flags(track.title) | sm.version_flags(track.original_title or "")) - sm.version_flags(source.title):
        return "version"
    if set(track.labels) & _VERSION_LABELS:
        return "version"
    title, artist, delta = sm.score_parts(source, track)
    if title < TITLE_MIN:
        return "title"
    if artist < 1.0:
        return "artist"
    if delta is None or delta > DURATION_TOLERANCE:
        return "duration"
    # spotify_match's detectors of non-songs ("type beat", "reaction") and cover acts.
    if sm._JUNK.search(names) and not sm._JUNK.search(source.title):
        return "junk"
    if sm._COVER_ARTIST.search(track.artist) and not sm._COVER_ARTIST.search(source.artist):
        return "cover"
    return None


def _answered(what: str, found: list[Any]) -> list[Any]:
    """A YouTube search for a song the original proves exists never has zero hits: throttled, not a miss."""
    if not found:
        raise ExtractionError(what, "no results")
    return found


# Each source answers (track, uploader) pairs; the uploader is only recorded with the mapping.
async def _songs(query: str) -> list[tuple[s.Track, str]]:
    return [(t, t.artist) for t in _answered("YT Music song search", await youtube_service.search_songs(query))]


async def _videos(query: str) -> list[tuple[s.Track, str]]:
    found = _answered("YouTube search", await youtube_service.search_track_candidates(query, "ytdlp"))
    return [(c.track, c.channel) for c in found if c.track]


async def _ytm_videos(query: str) -> list[tuple[s.Track, str]]:
    found = _answered("YT Music video search", await youtube_service.search_track_candidates(query, "ytm_videos"))
    return [(c.track, c.channel) for c in found if c.track]


async def _soundcloud(query: str) -> list[tuple[s.Track, str]]:
    return [(t, ev.channel) for t, ev in await sc.search_with_evidence(query, 10)]


SOURCES: tuple[tuple[str, Callable[[str], Awaitable[list[tuple[s.Track, str]]]]], ...] = (
    ("YT Music", _songs), ("YouTube", _videos), ("YT Music videos", _ytm_videos), ("SoundCloud", _soundcloud),
)


def _stored(video_id: str) -> tuple[dict[str, Any] | None, bool, s.Track | None]:
    """(cached stand-in, cached miss, saved track metadata) in one DB visit."""
    hit = read_cache(_HIT_KEY + video_id, HIT_TTL)
    miss = hit is None and read_cache(_MISS_KEY + video_id, MISS_TTL) is not None
    with Session(get_engine()) as session:
        row = session.get(TrackRow, video_id)
        track = row_to_track(row) if row else None
    return hit, miss, track


async def _source(video_id: str, saved: s.Track | None, err: AgeRestrictedError) -> sm.CsvRow:
    """What the original is: the saved track, else the age-gate answer's details, else a lookup."""
    if saved is not None:
        return sm.CsvRow(saved.title, saved.artist, saved.album, saved.duration or None)
    if err.title:
        title, artist = clean_title(err.title, err.author)
        return sm.CsvRow(title, artist, None, err.duration)
    t = await youtube_service.track(video_id)
    return sm.CsvRow(t.title, t.artist, t.album, t.duration or None)


async def _search(
    video_id: str, source: sm.CsvRow, explicit: bool, resolve: Callable[[str], Awaitable[Any]]
) -> tuple[dict[str, Any] | None, bool]:
    """(stand-in, every search answered). The first acceptable candidate that resolves wins."""
    # Normalized: punctuation such as " / " left yt-dlp's search with no results at all.
    query = sm.normalize(f"{primary_artist(source.artist)} {sm.clean_title(source.title)}")
    complete = True
    for name, search in SOURCES:
        try:
            found = await search(query)
        except (ExtractionError, httpx.HTTPError) as exc:
            log.info("stand-in search on %s failed for %s: %s", name, video_id, str(exc)[:200])
            complete = False
            continue
        picks = [(t, up) for t, up in found if t.video_id != video_id and accept(source, t) is None]
        if explicit:
            picks.sort(key=lambda p: not p[0].explicit)  # prefer the explicit edit, like the original
        for track, uploader in picks[:TRIES_PER_SOURCE]:
            try:
                await resolve(track.video_id)
            except ExtractionError as exc:  # includes another age gate: never chain stand-ins
                log.info("stand-in candidate %s for %s does not resolve: %s", track.video_id, video_id, str(exc)[:200])
                continue
            return {"id": track.video_id, "title": track.original_title or track.title, "uploader": uploader,
                    "duration": track.duration, "source": name}, True
    return None, complete


async def _find(video_id: str, err: AgeRestrictedError, resolve: Callable[[str], Awaitable[Any]]) -> dict[str, Any] | None:
    hit, miss, saved = await run_db(_stored, video_id)
    if hit is not None:
        log.info("age-restricted %s plays cached stand-in %s: %r by %s", video_id, hit.get("id"), hit.get("title"), hit.get("uploader"))
    if hit is None and not miss:
        source = await _source(video_id, saved, err)
        hit, complete = await _search(video_id, source, bool(saved and saved.explicit), resolve)
        if hit is not None:
            await run_db(write_cache, _HIT_KEY + video_id, hit)
            log.info("age-restricted %s (%s - %s) plays stand-in %s from %s: %r by %s, %.0f s",
                     video_id, source.artist, source.title, hit["id"], hit["source"], hit["title"], hit["uploader"],
                     hit["duration"] or 0)
        elif complete:
            await run_db(write_cache, _MISS_KEY + video_id, True)
            log.info("age-restricted %s (%s - %s): no stand-in found", video_id, source.artist, source.title)
        else:
            _known[video_id] = (None, time.time() + RETRY_SECONDS)
            return None
    ttl = HIT_TTL if hit is not None else MISS_TTL
    _known[video_id] = (hit, time.time() + ttl.total_seconds())
    return hit


async def find(video_id: str, err: AgeRestrictedError, resolve: Callable[[str], Awaitable[Any]]) -> str | None:
    """The stand-in id for age-restricted `video_id`, or None. `resolve(id)` raises when an id cannot play.

    Concurrent calls for one id share one search.
    """
    known, sub = remembered(video_id)
    if known:
        return sub
    fut = _inflight.get(video_id)
    if fut is None:
        fut = asyncio.ensure_future(_find(video_id, err, resolve))
        _inflight[video_id] = fut
        fut.add_done_callback(lambda f, v=video_id: (_inflight.pop(v, None), f.cancelled() or f.exception()))
    hit = await asyncio.shield(fut)
    return hit["id"] if hit else None
