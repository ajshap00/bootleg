"""Background warm-up of the unofficial (mixtapes) shelf's sources for the artists users play,
like and save most, so their artist pages find them cached.

Once a day (first run DELAY after startup) the top MAX_ARTISTS artists are picked: saved artists
first, then by plays plus LIKE_WEIGHT per liked track (see `top_artists`). Each artist whose sources are missing or due
to expire within a day (`unofficial.warm`) is rebuilt at background MusicBrainz priority, so user
requests go first; PAUSE between rebuilds spaces the Genius and Wikipedia calls too.
"""
from __future__ import annotations

import asyncio
import json
import logging
from collections import Counter

import httpx
from sqlmodel import Session, col, func, select

from . import musicbrainz as mb
from . import unofficial
from .db import get_engine, run_db
from .models import HistoryRow, Like, SavedArtist, TrackRow

log = logging.getLogger("bootleg.unofficial_warm")

DELAY = 600.0  # after startup, behind the other backfills
EVERY = 24 * 3600.0
MAX_ARTISTS = 50
PAUSE = 2.0
ERROR_PAUSE = 60.0  # after a MusicBrainz outage, before the next artist
MAX_FAILURES = 3
LIKE_WEIGHT = 5
TOP_TRACKS = 2000  # most-played tracks read per run


def _track_artist(data: str) -> tuple[str, str]:
    """(artist text, primary artist's browse id or "") of a stored track."""
    try:
        t = json.loads(data)
        return (t.get("artist") or "").strip(), t.get("artistId") or ""
    except (ValueError, AttributeError):
        return "", ""


def top_artists(session: Session, limit: int = MAX_ARTISTS) -> list[str]:
    """Artist names, most wanted first (see `top_artist_entries`)."""
    return [name for name, _ in top_artist_entries(session, limit)]


def top_artist_entries(session: Session, limit: int = MAX_ARTISTS) -> list[tuple[str, str]]:
    """(artist name, browse id or ""), most wanted first: saved artists, then plays + LIKE_WEIGHT
    per liked track. Tracks count per primary artist id, named by that id's most played artist
    text (a lone "Tyler, The Creator" beats "Drake, Future" for Drake's id: YT joins credits with
    ", "); tracks without an id count under the first credited name."""
    saved: list[tuple[str, str]] = []
    for browse_id, data in session.exec(
        select(SavedArtist.browse_id, SavedArtist.data).order_by(col(SavedArtist.created_at).desc())
    ).all():
        try:
            name = (json.loads(data).get("name") or "").strip()
        except (ValueError, AttributeError):
            continue
        if name:
            saved.append((name, browse_id))
    score: Counter[str] = Counter()
    texts: dict[str, Counter[str]] = {}
    plays = (
        select(TrackRow.data, func.count())
        .join(HistoryRow, col(HistoryRow.track_id) == col(TrackRow.id))
        .group_by(TrackRow.id).order_by(func.count().desc()).limit(TOP_TRACKS)
    )
    likes = select(TrackRow.data, func.count()).join(Like, col(Like.track_id) == col(TrackRow.id)).group_by(TrackRow.id)
    for rows, weight in ((session.exec(plays).all(), 1), (session.exec(likes).all(), LIKE_WEIGHT)):
        for data, n in rows:
            text, artist_id = _track_artist(data)
            if not text:
                continue
            key = artist_id or "name:" + unofficial._key(text.split(", ")[0])
            score[key] += n * weight
            texts.setdefault(key, Counter())[text if artist_id else text.split(", ")[0]] += n * weight
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    played = [(texts[k].most_common(1)[0][0], "" if k.startswith("name:") else k) for k, _ in score.most_common()]
    for name, browse_id in saved + played:
        if (k := unofficial._key(name)) and k not in seen:
            seen.add(k)
            out.append((name, browse_id))
    return out[:limit]


def _top_artists() -> list[str]:
    with Session(get_engine()) as session:
        return top_artists(session)


async def run_once(client: httpx.AsyncClient) -> int:
    """Warm every top artist that needs it; the number rebuilt. MAX_FAILURES MusicBrainz failures
    in a row end the run (the next one is a day later)."""
    built = failures = 0
    for name in await run_db(_top_artists):
        try:
            if await unofficial.warm(client, name):
                built += 1
                await asyncio.sleep(PAUSE)
            failures = 0
        except mb.MusicBrainzError:  # logged by the build
            failures += 1
            if failures >= MAX_FAILURES:
                break
            await asyncio.sleep(ERROR_PAUSE)
        except Exception as exc:  # noqa: BLE001 - best effort, never kill the loop
            log.warning("unofficial warm-up for %r failed: %s", name, exc)
    return built


async def run_forever(client: httpx.AsyncClient) -> None:
    await asyncio.sleep(DELAY)
    while True:
        try:
            log.info("unofficial warm-up: %d artists rebuilt", await run_once(client))
        except Exception as exc:  # noqa: BLE001 - e.g. the database read; try again tomorrow
            log.warning("unofficial warm-up failed: %s", exc)
        await asyncio.sleep(EVERY)
