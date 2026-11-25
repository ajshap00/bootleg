"""Personalized search: the user's taste profile, their own songs, their top artists' unreleased songs.

Everything here is per user and never enters the shared `/api/search` cache. See `app/taste.py`
and docs/API.md "Personalized search".
"""
from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session

from .. import overrides as ov
from .. import schemas as s
from .. import taste as tm
from ..auth import CurrentUser, current_user
from ..db import get_engine, run_db
from ..tracks_repo import load_tracks
from . import catalog

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
log = logging.getLogger("bootleg.taste")

PERSONAL_LIMIT = 20
UNRELEASED_LIMIT = 10
UNRELEASED_ARTISTS = 5
UNRELEASED_BUDGET = 2.5  # seconds for the whole /search/unreleased request


@router.get("/me/taste", response_model=s.TasteProfile)
async def my_taste(user: CurrentUser) -> s.TasteProfile:
    return (await tm.taste(user.id)).profile  # type: ignore[arg-type]


def _raw_tracks(ids: list[str]) -> dict[str, s.Track]:
    with Session(get_engine()) as session:
        return load_tracks(session, ids, raw=True)


@router.get("/search/personal", response_model=s.PersonalResults)
async def search_personal(user: CurrentUser, q: str = Query("")) -> s.PersonalResults:
    """The user's own songs whose title holds every query word (no network)."""
    q = q.strip()
    if not tm.parse_query(q)[0]:
        return s.PersonalResults(query=q)
    hits = tm.search_index(await tm.taste(user.id), q, PERSONAL_LIMIT)  # type: ignore[arg-type]
    tracks = await run_db(_raw_tracks, [e.track_id for e in hits]) if hits else {}
    out = [s.PersonalHit(track=tracks[e.track_id], plays=e.plays, liked=e.liked, origin="library")
           for e in hits if e.track_id in tracks]
    return await ov.apply_overrides(s.PersonalResults(query=q, tracks=out))


@router.get("/search/unreleased", response_model=s.PersonalResults)
async def search_unreleased(user: CurrentUser, q: str = Query("")) -> s.PersonalResults:
    """Unreleased songs of the user's top artists whose title matches the query. The whole request
    takes at most UNRELEASED_BUDGET: artists whose shelf is not ready by then are left out (their
    lookup keeps running and fills the shelf cache for the next keystroke)."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + UNRELEASED_BUDGET
    q = q.strip()
    toks, prefix = tm.parse_query(q)
    if not toks:
        return s.PersonalResults(query=q)
    try:
        t = await asyncio.wait_for(tm.taste(user.id), UNRELEASED_BUDGET)  # type: ignore[arg-type]
    except asyncio.TimeoutError:  # the build keeps running (shared, shielded) for the next request
        return s.PersonalResults(query=q)
    ids = t.yt_artists[:UNRELEASED_ARTISTS]
    found: dict[str, list[s.Track]] = {}
    tasks: dict[str, asyncio.Task[s.UnreleasedResults]] = {}
    for bid in ids:
        hit = catalog.unreleased_cache.get(bid)
        if hit is not None:
            found[bid] = hit.tracks
        else:
            tasks[bid] = asyncio.ensure_future(catalog._unreleased_results(bid))
    if tasks:
        await asyncio.wait(tasks.values(), timeout=max(0.0, deadline - loop.time()))
        for bid, task in tasks.items():
            if not task.done():
                catalog._in_background(task)
            elif not task.cancelled() and task.exception() is None:
                found[bid] = task.result().tracks
            elif not task.cancelled():
                log.info("search/unreleased: shelf for %s failed: %s", bid, task.exception())
    seen: set[str] = set()
    out: list[s.PersonalHit] = []
    for bid in ids:  # artist weight order, then the shelf's own order
        for track in await ov.apply_overrides(found.get(bid, [])):
            if track.id in seen or not tm.matches(tm.title_words(track.title), toks, prefix):
                continue
            seen.add(track.id)
            out.append(s.PersonalHit(track=track, plays=t.streams.get(track.id, 0), liked=track.id in t.likes,
                                     origin="unreleased"))
            if len(out) >= UNRELEASED_LIMIT:
                return s.PersonalResults(query=q, tracks=out)
    return s.PersonalResults(query=q, tracks=out)
