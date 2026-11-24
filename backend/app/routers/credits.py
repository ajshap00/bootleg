"""Song credits (performers, writers, producers) for Now Playing, from Genius."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Query, Request

from .. import genius
from .. import schemas as s
from ..auth import current_user

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
log = logging.getLogger("bootleg.credits")


@router.get("/credits", response_model=s.SongCredits)
async def song_credits(
    request: Request,
    title: str = Query(min_length=1, max_length=300),
    artist: str = Query(min_length=1, max_length=300),
    duration: float | None = Query(default=None, ge=0),  # noqa: ARG001 (Genius has no lengths; kept for the client's key)
) -> s.SongCredits:
    """Empty when Genius has no song whose title and primary artist both match: wrong credits are
    worse than none. A Genius outage also answers empty (uncached, so the next ask retries)."""
    try:
        found = await genius.song_credits(request.app.state.http, title, artist)
    except genius.GeniusError as exc:
        log.info("credits lookup failed: %s", exc)
        return s.SongCredits()
    return s.SongCredits.model_validate(found) if found else s.SongCredits()
