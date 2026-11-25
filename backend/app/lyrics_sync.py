"""Which tracks have synced lyrics that line up with them, for the "Synced" tag on track rows.

Every lyrics lookup stores what its synced lines were timed to (`lyrics.Timing`, or None when it
found none that fit) per played id, in ExternalCache under STORE_KEY. Tags only read those rows,
never a provider, and judge them with the same rule as the lyrics response (`lyrics.synced_fits`)
against the row's length, so a tag and the lyrics view never disagree. No row = no tag.

Rows fill in as tracks play, and from a paced background warm-up with two sources:

- The front queue: what users are looking at. Search results (`/api/search`, `/search/youtube`,
  `/search/soundcloud`) and rows asking for their tag with no stored lookup yet (when the client
  sends title and artist) jump to its head (`enqueue(..., first=True)`); an artist's unreleased and
  From YouTube shelves join its tail when served. At most MAX_QUEUE jobs, deduped by id (`_queued`).
- The backfill, read only while the front queue is empty: every song any user knows. Each scan
  (again after RESCAN) lists the distinct track ids of history (most played, then most recent,
  first), then playlist entries and likes, and walks them PAGE at a time. Stored tracks give their
  own lyrics id; an unresolved `spotify:` / `itunes:` placeholder is mapped to the YouTube track
  its resolve would play, from stored data only (the catalog metadata caches, the import matcher's
  cached answer and `imports.pick_match`); one never resolved is skipped (no Spotify or Apple
  calls). Ids with a fresh stored row (`_fresh`) are skipped.

`run_forever` looks jobs up one at a time, PAUSE apart (after a failure too), skipping Genius and
AZLyrics (plain text only, no use for a tag). At most MAX_PER_DAY provider calls a day; the
backfill stops FRONT_RESERVE short of that, so searches still get their tags the same day.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from typing import NamedTuple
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
BACKFILL = True  # tests turn the known-songs scan off
MAX_QUEUE = 500
MAX_PER_DAY = 2000  # provider calls (a stored, fresh id costs none)
FRONT_RESERVE = 500  # calls a day the backfill leaves to the front queue
PAUSE = 4.0
RESCAN = timedelta(days=1)  # the known-songs list is read again after this (new songs)
IDLE = 3600.0  # nothing to do: look again (day rollover, rescan) after this long at most
PAGE = 200  # known ids turned into jobs at a time
_CHUNK = 500
# Ids the lyrics route never looks up by: unresolved catalog placeholders (the client waits for the match).
_RESOLVE_PREFIXES = ("spotify:", "itunes:")


def _fresh(hit: tuple[lyrics.Timing | None, float] | None) -> bool:
    """A stored row that needs no new lookup: a timing is permanent, "none fit" lasts REFRESH."""
    return hit is not None and (hit[0] is not None or hit[1] < REFRESH.total_seconds())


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

class Job(NamedTuple):
    """One warm-up lookup: the lyrics id, and what the lyrics route would look it up by."""

    vid: str
    title: str
    artist: str
    duration: float


_queue: deque[Job] = deque()
_queued: set[str] = set()
_wake = asyncio.Event()


def enqueue(tracks: list[s.Track], *, first: bool = False) -> None:
    """Queue tracks for a lyrics lookup (those already stored are skipped when their turn comes)."""
    enqueue_jobs([Job(vid, t.title, t.artist, t.duration) for t in tracks if (vid := lyrics_id(t))], first=first)


def enqueue_jobs(jobs: list[Job], *, first: bool = False) -> None:
    """Add to the front queue: its tail, or with `first` its head (in order; the tail makes room)."""
    if not WARM:
        return
    fresh = [j for j in dict((j.vid, j) for j in jobs if j.vid and j.duration > 0 and j.title and j.artist).values()
             if j.vid not in _queued]
    if first:
        fresh = fresh[:MAX_QUEUE]
        while _queue and len(_queue) + len(fresh) > MAX_QUEUE:
            _queued.discard(_queue.pop().vid)
        _queue.extendleft(reversed(fresh))
        _queued.update(j.vid for j in fresh)
    else:
        for j in fresh[: max(0, MAX_QUEUE - len(_queue))]:
            _queued.add(j.vid)
            _queue.append(j)
    if _queue:
        _wake.set()


# --- backfill: every song a user knows ---

def _known_ids() -> list[str]:
    """Distinct track ids users know: history (most played, then most recent, first), then
    playlist entries and likes."""
    with Session(get_engine()) as session:
        conn = session.connection()
        rows = conn.exec_driver_sql(
            "SELECT track_id FROM history GROUP BY track_id ORDER BY COUNT(*) DESC, MAX(played_at) DESC"
        ).fetchall()
        rows += conn.exec_driver_sql("SELECT track_id FROM playlist_entries ORDER BY added_at DESC").fetchall()
        rows += conn.exec_driver_sql("SELECT track_id FROM likes ORDER BY created_at DESC").fetchall()
    return list(dict.fromkeys(r[0] for r in rows))


def _resolved(track_id: str, stored: s.Track | None) -> s.Track | None:
    """The YouTube track a `spotify:` / `itunes:` id resolves to, from stored data only (the rows
    `imports.resolve_source` would search by, and the import matcher's cached answer); None when
    it was never resolved."""
    from . import itunes
    from . import spotify_catalog as spc
    from . import spotify_match as sm
    from .routers import imports

    rows: list[sm.CsvRow] = []
    metas: list[str] = []
    if (apple_id := itunes.parse_id(track_id)) is not None:
        metas.append(f"itunes:track:{apple_id}")
    elif (sp_id := spc.parse_id(track_id)) is not None:
        metas += [f"spcat:track-full:{sp_id}", f"spcat:track:{sp_id}"]
    for key in metas:
        hit = external_cache.read_with_age(key)
        meta = hit[0].get("v") if hit and isinstance(hit[0], dict) else None
        if meta:
            rows.append(imports._row_from_catalog(meta))
    if stored is not None and stored.source == "spotify":
        rows.append(sm.CsvRow(stored.title, stored.artist, stored.album, None))
    for row in rows:
        hit = external_cache.read_with_age(sm.cache_key(row, "full"))
        cached = hit[0] if hit and isinstance(hit[0], dict) else None
        if not cached or not cached.get("match"):
            continue
        try:
            result = imports.MatchResult(
                s.Track.model_validate(cached["match"]),
                cached.get("confidence") or 0.0,
                [s.Track.model_validate(t) for t in cached.get("alternatives") or []],
            )
        except ValueError:
            continue
        if (best := imports.pick_match(row, result)) is not None:
            return best
    return None


def _backfill_jobs(ids: list[str]) -> list[Job]:
    """Jobs for these known ids, in order: placeholders mapped (`_resolved`), unresolved ones and
    ids with a fresh stored row left out."""
    from .tracks_repo import load_tracks

    with Session(get_engine()) as session:
        tracks = load_tracks(session, ids)
    jobs: list[Job] = []
    for tid in ids:
        t = tracks.get(tid)
        if t is None and not tid.startswith(_RESOLVE_PREFIXES):
            continue
        if t is None or lyrics_id(t) is None:
            try:
                t = _resolved(tid, t)
            except Exception as exc:  # noqa: BLE001 - one odd cache row must not drop the page
                log.warning("lyrics backfill could not map %r: %s", tid, exc)
                continue
        if t is not None and (vid := lyrics_id(t)) and t.duration > 0 and t.title and t.artist:
            jobs.append(Job(vid, t.title, t.artist, t.duration))
    stored = _read(list(dict.fromkeys(j.vid for j in jobs)))
    return [j for j in jobs if not _fresh(stored.get(j.vid))]


class _Scan:
    """One pass over the known songs: its id list, how far it got, the page's jobs."""

    ids: list[str] = []
    pos = 0
    at = float("-inf")  # monotonic time of the last scan
    jobs: deque[Job] = deque()
    seen: set[str] = set()  # lyrics ids handed out this pass


def _reset_scan() -> None:
    _Scan.ids, _Scan.pos, _Scan.at = [], 0, float("-inf")
    _Scan.jobs.clear()
    _Scan.seen.clear()


async def _next_backfill() -> Job | None:
    """The next known song to look up, or None until the next scan is due."""
    while True:
        while _Scan.jobs:
            j = _Scan.jobs.popleft()
            if j.vid not in _queued and j.vid not in _Scan.seen:
                _Scan.seen.add(j.vid)
                return j
        if _Scan.pos >= len(_Scan.ids):
            if time.monotonic() - _Scan.at < RESCAN.total_seconds():
                return None
            _Scan.ids, _Scan.pos, _Scan.at = await run_db(_known_ids), 0, time.monotonic()
            _Scan.seen.clear()
            if not _Scan.ids:
                return None
        page = _Scan.ids[_Scan.pos : _Scan.pos + PAGE]
        _Scan.pos += len(page)
        _Scan.jobs.extend(await run_db(_backfill_jobs, page))


async def _next_job(*, backfill: bool = True) -> Job | None:
    """The front queue's head, else (when `backfill`) the next known song."""
    if _queue:
        return _queue.popleft()
    return await _next_backfill() if backfill and BACKFILL else None


async def warm_one(client: httpx.AsyncClient, job: Job) -> bool:
    """Look `job` up unless it has a fresh row; True when it called the providers."""
    if _fresh((await run_db(_read, [job.vid])).get(job.vid)):
        return False
    found = await lyrics.lookup_lyrics(client, job.vid, job.title, job.artist, round(job.duration), synced_only=True)
    if found.complete or found.timing:
        await record(job.vid, found.timing)
    return True


async def run_forever(client: httpx.AsyncClient) -> None:
    if not WARM:
        return
    day, done = 0, 0
    while True:
        if int(time.time() // 86400) != day:
            day, done = int(time.time() // 86400), 0
        _wake.clear()
        try:
            job = await _next_job(backfill=done < MAX_PER_DAY - FRONT_RESERVE) if done < MAX_PER_DAY else None
        except Exception as exc:  # noqa: BLE001 - a failed scan (locked DB) must not end the warm-up
            log.warning("lyrics backfill scan failed: %s", exc)
            await asyncio.sleep(PAUSE)
            continue
        if job is None:
            if done >= MAX_PER_DAY:
                await asyncio.sleep(3600)
                continue
            try:
                await asyncio.wait_for(_wake.wait(), IDLE)
            except TimeoutError:
                pass
            continue
        try:
            if await warm_one(client, job):
                done += 1
                await asyncio.sleep(PAUSE)
        except Exception as exc:  # noqa: BLE001 - best effort, never kill the loop
            log.warning("lyrics warm-up for %r failed: %s", job.vid, exc)
            await asyncio.sleep(PAUSE)  # pace failures too: a failing provider must not be hammered
        finally:
            _queued.discard(job.vid)
