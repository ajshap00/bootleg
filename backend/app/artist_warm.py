"""Background warm-up of the stored artist pages (`routers.catalog`) for the artists users save
and play most (`unofficial_warm.top_artist_entries`), so opening them paints at once.

Once a day (first run DELAY after startup) the top MAX_ARTISTS artists with a browse id are
checked; each whose stored page is missing or older than REFRESH_AGE is rebuilt, one at a time,
PAUSE apart (about five YouTube calls each: this IP is throttled after a few hundred). A build a
user started goes first: the warm-up waits while any artist page is building. A YouTube failure
or a partial page ends the run (the next one is a day later).
"""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from sqlmodel import Session

from . import external_cache
from . import youtube_service as yt
from .db import get_engine, run_db
from .errors import ApiError
from .unofficial_warm import top_artist_entries

log = logging.getLogger("bootleg.artist_warm")

DELAY = 900.0  # after startup, behind the other backfills
EVERY = 24 * 3600.0
MAX_ARTISTS = 15
REFRESH_AGE = timedelta(hours=20)
PAUSE = 20.0
BUSY_POLL = 5.0


def _top_ids() -> list[str]:
    with Session(get_engine()) as session:
        entries = top_artist_entries(session, MAX_ARTISTS * 2)
    ids = [bid for _, bid in entries if bid and not bid.startswith("spotify:")]
    return list(dict.fromkeys(ids))[:MAX_ARTISTS]


async def run_once() -> int:
    """Rebuild every top artist's page that needs it; the number rebuilt."""
    from .routers import catalog  # it imports most of the app

    built = 0
    for browse_id in await run_db(_top_ids):
        hit = await external_cache.aread_with_age(catalog.store_key(browse_id))
        if hit is not None and hit[1] < REFRESH_AGE:
            continue
        while catalog._artist_builds:  # a user is waiting on a page: never compete with it
            await asyncio.sleep(BUSY_POLL)
        try:
            page = await catalog.rebuild_artist_page(browse_id)
        except yt.ExtractionError as exc:
            log.info("artist warm-up stopped at %s: %s", browse_id, exc)
            break
        except ApiError:  # not an artist page (any more)
            continue
        if page.stale:  # partial: YouTube is slow or throttling, try again tomorrow
            log.info("artist warm-up stopped at %s: partial page", browse_id)
            break
        built += 1
        await asyncio.sleep(PAUSE)
    return built


async def run_forever() -> None:
    await asyncio.sleep(DELAY)
    while True:
        try:
            log.info("artist warm-up: %d pages rebuilt", await run_once())
        except Exception as exc:  # noqa: BLE001 - e.g. the database read; try again tomorrow
            log.warning("artist warm-up failed: %s", exc)
        await asyncio.sleep(EVERY)
