"""Unofficial releases: mixtapes that exist only off streaming (MusicBrainz + YouTube)."""
from __future__ import annotations

import asyncio
import re
import uuid

import httpx
from fastapi import APIRouter, Depends, Request

from .. import genius
from .. import musicbrainz as mb
from .. import schemas as s
from .. import unofficial
from .. import unreleased as unreleased_mod
from .. import youtube_service as yt
from ..auth import current_user
from ..cache import BoundedDict
from ..errors import ApiError, not_found
from ..overrides import apply_overrides
from .catalog import artist_cache, artist_page, last_artist_pages

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
_GENIUS_ID = re.compile(r"genius:\d{1,12}")  # a Genius project (no MusicBrainz group)
# The last list served per artist page: album suggestions read it and never trigger the lookups.
listed: BoundedDict[str, list[s.UnofficialRelease]] = BoundedDict(256)
ARTIST_NAME_SECONDS = 30.0  # the raw artist lookup; on timeout the page build is awaited instead


@router.get("/artist/{browse_id}/unofficial", response_model=list[s.UnofficialRelease])
async def artist_unofficial(browse_id: str, request: Request) -> list[s.UnofficialRelease]:
    return await shelf(request.app.state.http, browse_id)


_shelves: dict[str, asyncio.Task[list[s.UnofficialRelease]]] = {}


async def shelf(http: httpx.AsyncClient, browse_id: str) -> list[s.UnofficialRelease]:
    """The artist's unofficial shelf; concurrent requests (the shelf, the artist page's prewarm)
    share one build."""
    task = _shelves.get(browse_id)
    if task is None or task.get_loop() is not asyncio.get_running_loop():  # tests run several loops
        task = asyncio.create_task(_build_shelf(http, browse_id))
        _shelves[browse_id] = task

        def done(t: asyncio.Task[list[s.UnofficialRelease]], k: str = browse_id) -> None:
            if _shelves.get(k) is t:
                del _shelves[k]
            if not t.cancelled():
                t.exception()  # retrieved: a failure is raised to every waiter

        task.add_done_callback(done)
    return await asyncio.shield(task)  # a dropped request must not cancel the shared build


async def _build_shelf(http: httpx.AsyncClient, browse_id: str) -> list[s.UnofficialRelease]:
    """The lookups start from the artist's name, known before the full artist page is built; the
    page's official titles are only needed to filter at the end."""
    page_task = asyncio.ensure_future(artist_page(browse_id))
    try:
        name = await _artist_name(browse_id, page_task)

        async def official() -> list[str]:
            page = await page_task
            return [a.title for a in page.albums + page.singles]

        releases = await unofficial.list_releases(http, name, official())
        await page_task  # a failed artist page fails the shelf, as before
    finally:
        page_task.add_done_callback(lambda t: t.cancelled() or t.exception())
    listed[browse_id] = releases
    return releases


async def _artist_name(browse_id: str, page_task: asyncio.Future[s.ArtistPage]) -> str:
    """From a page served before, else from the raw artist lookup the page build shares (one YT
    call), else from the page itself."""
    page = artist_cache.get(browse_id) or last_artist_pages.get(browse_id)
    if page is not None and page.name:
        return page.name
    try:
        raw, _ = await unreleased_mod.artist_raw(browse_id, ARTIST_NAME_SECONDS)
        if name := raw.get("name"):
            return name
    except yt.ExtractionError:
        pass
    return (await page_task).name


@router.get("/unofficial/{release_group_id}", response_model=s.UnofficialTape)
async def unofficial_tape(release_group_id: str, request: Request) -> s.UnofficialTape:
    if not _GENIUS_ID.fullmatch(release_group_id):
        try:
            uuid.UUID(release_group_id)
        except ValueError:
            raise not_found("release") from None
    try:
        return await apply_overrides(await unofficial.resolve(request.app.state.http, release_group_id))
    except (mb.MusicBrainzError, genius.GeniusError) as exc:
        raise ApiError(502, str(exc)) from exc
    except unofficial.ReleaseNotFound:
        raise not_found("release") from None
