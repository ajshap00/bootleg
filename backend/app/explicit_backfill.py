"""Background backfill of the explicit flag on stored YouTube tracks and saved albums.

Rows saved before Track / AlbumSummary carried `explicit` read back as False. Each process start
scans the stored rows, applies answers already cached (no network), and looks up the rest on
YT Music, cheapest first: one `get_album` per album (album tracks carry `isExplicit`), and for a
song stored without an album, `get_watch_playlist` to find its album. Watch, song and video items
carry no explicit flag, so a plain YouTube upload with no album is recorded as not explicit.

An ExternalCache row per video id / album id is both the result cache and the "checked" mark.
It is written only after a successful answer, so a failed lookup is retried on the next start,
and a row later re-saved with a stale `false` is repaired from the cache on the next start.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from collections import defaultdict
from collections.abc import Callable, Iterable
from typing import Any, TypeVar

from sqlmodel import Session, select

from . import schemas as s
from . import youtube_service as yt
from .db import get_engine, run_db
from .models import ExternalCache, SavedAlbum, TrackRow, utcnow
from .unofficial_match import norm

log = logging.getLogger("bootleg.explicit")

DELAY = 150.0  # after startup, behind the attribution backfill (60 s) and Spotify credits (90 s)
PAUSE = 1.0  # between YT Music calls: this IP gets rate limited
MAX_LOOKUPS = 300  # per run (each process start); the rest continue next start
MAX_FAILURES = 3  # consecutive failed calls end the run
BACKOFF_MAX = 60.0

TRACK_KEY = "explicit:v:"
ALBUM_KEY = "explicit:a:"
_YT_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_CHUNK = 500
T = TypeVar("T")


def is_youtube(track: s.Track) -> bool:
    """A real YouTube video id (not sc:, spotify:, segment `@` or unofficial ids)."""
    return track.source in ("ytmusic", "youtube") and track.id == track.video_id and bool(_YT_ID.fullmatch(track.id))


# ---------------------------------------------------------------- database (always via run_db)

def _cached(session: Session, keys: Iterable[str]) -> dict[str, bool]:
    keys = list(keys)
    out: dict[str, bool] = {}
    for i in range(0, len(keys), _CHUNK):
        rows = session.exec(select(ExternalCache).where(ExternalCache.key.in_(keys[i:i + _CHUNK]))).all()  # type: ignore[attr-defined]
        out.update({r.key: bool(json.loads(r.value_json)) for r in rows})
    return out


def _scan() -> tuple[set[str], set[str], list[s.Track], list[str]]:
    """(tracks / saved albums cached explicit but stored false, tracks to look up, albums to look up)."""
    with Session(get_engine()) as session:
        tracks = [s.Track.model_validate_json(r.data) for r in session.exec(select(TrackRow)).all()]
        tracks = [t for t in tracks if is_youtube(t)]
        albums = sorted({b for b in session.exec(select(SavedAlbum.browse_id)).all() if b.startswith("MPREb")})
        known = _cached(session, [TRACK_KEY + t.id for t in tracks] + [ALBUM_KEY + b for b in albums])
    fix_tracks = {t.id for t in tracks if known.get(TRACK_KEY + t.id) and not t.explicit}
    todo = [t for t in tracks if TRACK_KEY + t.id not in known]
    return fix_tracks, {b for b in albums if known.get(ALBUM_KEY + b)}, todo, [b for b in albums if ALBUM_KEY + b not in known]


def _remember(tracks: dict[str, bool], albums: dict[str, bool]) -> None:
    entries = [(TRACK_KEY + k, v) for k, v in tracks.items()] + [(ALBUM_KEY + k, v) for k, v in albums.items()]
    with Session(get_engine()) as session:
        for key, value in entries:
            session.merge(ExternalCache(key=key, value_json=json.dumps(value), fetched_at=utcnow()))
        session.commit()


def _apply(tracks: Iterable[str], albums: Iterable[str]) -> int:
    """Mark stored rows explicit (re-reads each row). Only false becomes true: a cached false may
    just mean "not found", and must not undo a true saved from a fuller source. Returns rows changed."""
    tracks, albums = list(tracks), list(albums)
    changed = 0
    with Session(get_engine()) as session:
        for i in range(0, len(tracks), _CHUNK):
            for row in session.exec(select(TrackRow).where(TrackRow.id.in_(tracks[i:i + _CHUNK]))).all():  # type: ignore[attr-defined]
                t = s.Track.model_validate_json(row.data)
                if not t.explicit:
                    row.data = t.model_copy(update={"explicit": True}).model_dump_json(by_alias=True)
                    session.add(row)
                    changed += 1
        for i in range(0, len(albums), _CHUNK):
            for row in session.exec(select(SavedAlbum).where(SavedAlbum.browse_id.in_(albums[i:i + _CHUNK]))).all():  # type: ignore[attr-defined]
                a = s.AlbumSummary.model_validate_json(row.data)
                if not a.explicit:
                    row.data = a.model_copy(update={"explicit": True}).model_dump_json(by_alias=True)
                    session.add(row)
                    changed += 1
        session.commit()
    return changed


# ---------------------------------------------------------------- YT Music answers

class AlbumAnswer:
    """Explicit flags from one `get_album` response."""

    def __init__(self, raw: dict[str, Any]) -> None:
        items = [i for i in raw.get("tracks") or [] if isinstance(i, dict)]
        self.by_id = {i["videoId"]: bool(i.get("isExplicit")) for i in items if i.get("videoId")}
        # Titles that normalize to nothing (non-Latin) or that disagree are no evidence.
        titles: dict[str, set[bool]] = defaultdict(set)
        for i in items:
            if key := norm(i.get("title")):
                titles[key].add(bool(i.get("isExplicit")))
        self.by_title = {k: v.pop() for k, v in titles.items() if len(v) == 1}
        self.explicit = bool(raw.get("isExplicit")) or any(i.get("isExplicit") for i in items)

    def track(self, t: s.Track) -> bool:
        """By video id, else by title (the album may list a different id for the same song)."""
        if t.id in self.by_id:
            return self.by_id[t.id]
        return self.by_title.get(norm(t.title), False)


def _watch_album_id(raw: dict[str, Any], video_id: str) -> str | None:
    first = (raw.get("tracks") or [None])[0]
    if not first or first.get("videoId") != video_id:
        return None
    album = first.get("album")
    return album.get("id") if isinstance(album, dict) else None


class _Stop(Exception):
    """Lookup budget spent or YouTube keeps failing: continue next start."""


async def backfill(delay: float = DELAY, pause: float = PAUSE, max_lookups: int = MAX_LOOKUPS) -> int:
    """Correct `explicit` on stored tracks and saved albums. Never raises; returns rows changed."""
    await asyncio.sleep(delay)
    lookups = failures = 0
    changed = 0

    async def fetch(what: str, fn: Callable[[], T]) -> T | None:
        """One throttled YT Music call; None when it failed (nothing is marked, so it retries)."""
        nonlocal lookups, failures
        if lookups >= max_lookups:
            raise _Stop
        lookups += 1
        try:
            result = await yt._call(what, fn)
        except yt.ExtractionError as exc:
            failures += 1
            log.info("explicit backfill: %s", exc.message)
            if failures >= MAX_FAILURES:
                raise _Stop from exc
            await asyncio.sleep(min(BACKOFF_MAX, pause * 4 ** failures))
            return None
        failures = 0
        await asyncio.sleep(pause)
        return result

    async def save(tracks: dict[str, bool], albums: dict[str, bool]) -> None:
        nonlocal changed
        await run_db(_remember, tracks, albums)
        changed += await run_db(_apply, [k for k, v in tracks.items() if v], [k for k, v in albums.items() if v])

    answers: dict[str, AlbumAnswer] = {}

    async def album(browse_id: str) -> AlbumAnswer | None:
        if browse_id not in answers:
            raw = await fetch("Explicit album lookup failed", lambda: yt._ytmusic().get_album(browse_id))
            if raw is None:
                return None
            answers[browse_id] = AlbumAnswer(raw)
        return answers[browse_id]

    try:
        track_flags, album_flags, todo, saved_albums = await run_db(_scan)
        changed += await run_db(_apply, track_flags, album_flags)

        by_album: dict[str, list[s.Track]] = defaultdict(list)
        orphans: list[s.Track] = []
        uploads: dict[str, bool] = {}
        for t in todo:
            if t.album_id:
                by_album[t.album_id].append(t)
            elif t.source == "ytmusic":
                orphans.append(t)
            else:
                uploads[t.id] = False  # plain YouTube upload: YT Music marks no video explicit
        if uploads:
            await save(uploads, {})

        async def settle(browse_id: str, tracks: list[s.Track]) -> None:
            answer = await album(browse_id)
            if answer is not None:
                found = {**answer.by_id, **{t.id: answer.track(t) for t in tracks}}
                await save(found, {browse_id: answer.explicit})

        for browse_id in sorted(set(by_album) | set(saved_albums)):
            await settle(browse_id, by_album.get(browse_id, []))
        for t in orphans:
            raw = await fetch("Explicit track lookup failed", lambda vid=t.id: yt._watch_blocking(vid, 1))
            if raw is None:
                continue
            browse_id = _watch_album_id(raw, t.id)
            if browse_id is None:
                await save({t.id: False}, {})
            else:
                await settle(browse_id, [t])
    except _Stop:
        log.info("explicit backfill paused after %d lookups; continues next start", lookups)
    except Exception as exc:  # noqa: BLE001 - best effort
        log.warning("explicit backfill stopped: %s", exc)
    if changed:
        log.info("explicit backfill corrected %d stored rows", changed)
    return changed
