"""Which tracks have synced lyrics that line up with them, for the "Synced" tag on track rows.

Every lyrics lookup stores what its synced lines were timed to (`lyrics.Timing`, or None when it
found none that fit) per played id, in ExternalCache under STORE_KEY. Tags only read those rows,
never a provider, and judge them with the same rule as the lyrics response (`lyrics.synced_fits`)
against the row's length, so a tag and the lyrics view never disagree. No row = no tag.

Rows fill in as tracks play, and from a background warm-up of the lists where picking a version
matters (an artist's unreleased and From YouTube shelves): `enqueue` queues their tracks, and
`run_forever` looks them up one at a time, PAUSE apart, at most MAX_PER_DAY a day, skipping Genius
and AZLyrics (plain text only, no use for a tag).
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from datetime import datetime, timedelta, timezone

import httpx
from sqlmodel import Session, col, select

from . import external_cache
from . import lyrics
from . import schemas as s
from .db import get_engine, run_db
from .models import ExternalCache

log = logging.getLogger("bootleg.lyrics_sync")

STORE_KEY = "lyrics-timing:v1:"
REFRESH = timedelta(days=30)  # a stored "none fit" is looked up again after this
WARM = True  # tests turn the background lookups off
MAX_QUEUE = 500
MAX_PER_DAY = 300
PAUSE = 8.0
_CHUNK = 500
# Ids the lyrics route never looks up by: unresolved catalog placeholders (the client waits for the match).
_RESOLVE_PREFIXES = ("spotify:", "itunes:")


def lyrics_id(track: s.Track) -> str | None:
    """The id a track's lyrics are looked up by (as the client's `lyricsParams`): a segment's own
    id, else the played video id; None for a track resolved only when played."""
    if track.segment_start is not None:
        return track.id
    return None if track.video_id.startswith(_RESOLVE_PREFIXES) else track.video_id


def _encode(t: lyrics.Timing | None) -> dict:
    return {"timing": t._asdict() if t else None}


def _decode(value: object) -> lyrics.Timing | None:
    try:
        t = value.get("timing") if isinstance(value, dict) else None
        return lyrics.Timing(**t) if isinstance(t, dict) else None
    except TypeError:
        return None


async def record(video_id: str, timing: lyrics.Timing | None) -> None:
    await external_cache.awrite(STORE_KEY + video_id, _encode(timing))


def _read(ids: list[str]) -> dict[str, tuple[lyrics.Timing | None, float]]:
    """id -> (stored timing, row age in seconds), for ids with a row."""
    out: dict[str, tuple[lyrics.Timing | None, float]] = {}
    now = datetime.now(timezone.utc)
    with Session(get_engine()) as session:
        for i in range(0, len(ids), _CHUNK):
            keys = [STORE_KEY + v for v in ids[i : i + _CHUNK]]
            for row in session.exec(select(ExternalCache).where(col(ExternalCache.key).in_(keys))).all():
                fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
                out[row.key[len(STORE_KEY):]] = (_decode(json.loads(row.value_json)), (now - fetched).total_seconds())
    return out


async def synced_ids(items: list[tuple[str, float]]) -> list[str]:
    """The ids among (lyrics id, played length) whose stored synced lines fit that length."""
    stored = await run_db(_read, list(dict.fromkeys(v for v, _ in items)))
    return list(dict.fromkeys(
        v for v, d in items if v in stored and lyrics.synced_fits(stored[v][0], d)
    ))


# --- background warm-up ---

_queue: deque[s.Track] = deque()
_queued: set[str] = set()
_wake = asyncio.Event()


def enqueue(tracks: list[s.Track]) -> None:
    """Queue tracks for a lyrics lookup (those already stored are skipped when their turn comes)."""
    if not WARM:
        return
    for t in tracks:
        vid = lyrics_id(t)
        if vid and vid not in _queued and len(_queue) < MAX_QUEUE and t.duration > 0:
            _queued.add(vid)
            _queue.append(t)
    if _queue:
        _wake.set()


async def warm_one(client: httpx.AsyncClient, track: s.Track) -> bool:
    """Look `track` up unless it has a fresh row; True when it called the providers."""
    vid = lyrics_id(track)
    if not vid:
        return False
    hit = (await run_db(_read, [vid])).get(vid)
    if hit is not None and (hit[0] is not None or hit[1] < REFRESH.total_seconds()):
        return False
    found = await lyrics.lookup_lyrics(client, vid, track.title, track.artist, round(track.duration), synced_only=True)
    if found.complete or found.timing:
        await record(vid, found.timing)
    return True


async def run_forever(client: httpx.AsyncClient) -> None:
    day, done = 0, 0
    while True:
        await _wake.wait()
        while _queue:
            if int(time.time() // 86400) != day:
                day, done = int(time.time() // 86400), 0
            if done >= MAX_PER_DAY:
                break
            track = _queue.popleft()
            try:
                if await warm_one(client, track):
                    done += 1
                    await asyncio.sleep(PAUSE)
            except Exception as exc:  # noqa: BLE001 - best effort, never kill the loop
                log.warning("lyrics warm-up for %r failed: %s", track.id, exc)
            finally:
                _queued.discard(lyrics_id(track) or "")
        if done >= MAX_PER_DAY:
            await asyncio.sleep(3600)
            continue
        _wake.clear()
