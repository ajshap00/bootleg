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
from ..cache import BoundedDict, TTLCache
from ..errors import ApiError, not_found
from ..overrides import apply_overrides
from .catalog import artist_cache, artist_page, last_artist_pages

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
_GENIUS_ID = re.compile(r"genius:\d{1,12}")  # a Genius project (no MusicBrainz group)
# The last list served per artist page: album suggestions read it and never trigger the lookups.
listed: BoundedDict[str, list[s.UnofficialRelease]] = BoundedDict(256)
ARTIST_NAME_SECONDS = 30.0  # the raw artist lookup; on timeout the page build is awaited instead


SHELF_WAIT = 4.0  # the shelf request answers by then; a slower build keeps running for the next one
MAX_SHELF_FAILURES = 3  # failed builds in a row before an empty shelf counts as the answer
shelf_cache: TTLCache[list[s.UnofficialRelease]] = TTLCache(600)  # finished, trusted shelves
_failures: BoundedDict[str, int] = BoundedDict(256)
# How a build ended: OK; FAILED (MusicBrainz failed just now, counted); WAITING (a recent failure
# is still in its MB_FAILURE_TTL, nothing was tried: answered as pending, not counted).
OK, FAILED, WAITING = "ok", "failed", "waiting"


@router.get("/artist/{browse_id}/unofficial", response_model=s.UnofficialShelf)
async def artist_unofficial(browse_id: str, request: Request) -> s.UnofficialShelf:
    """The shelf, or `degraded` (the client asks again) while its build is still running or failed
    (MusicBrainz or YouTube trouble) and will be retried, with whatever was listed before."""
    cached = shelf_cache.get(browse_id)
    if cached is not None:
        return s.UnofficialShelf(releases=cached)
    job = _shelf_job(request.app.state.http, browse_id)
    await asyncio.wait({job}, timeout=SHELF_WAIT)  # never cancels the shared build
    if job.done() and not job.cancelled() and job.exception() is None and job.result()[1] == OK:
        return s.UnofficialShelf(releases=job.result()[0])
    retry = not job.done() or _failures.get(browse_id, 0) < MAX_SHELF_FAILURES
    return s.UnofficialShelf(releases=listed.get(browse_id, []), degraded=retry)


_shelves: dict[str, asyncio.Task[tuple[list[s.UnofficialRelease], str]]] = {}


async def shelf(http: httpx.AsyncClient, browse_id: str) -> list[s.UnofficialRelease]:
    """The artist's unofficial shelf (the artist page's prewarm joins the shelf's own build)."""
    cached = shelf_cache.get(browse_id)
    if cached is not None:
        return cached
    return (await asyncio.shield(_shelf_job(http, browse_id)))[0]


def _shelf_job(http: httpx.AsyncClient, browse_id: str) -> asyncio.Task[tuple[list[s.UnofficialRelease], str]]:
    """The running build, started when none is; concurrent requests share it. A finished build
    that did not fail is cached; failures are counted (a success resets the count)."""
    task = _shelves.get(browse_id)
    if task is None or task.get_loop() is not asyncio.get_running_loop():  # tests run several loops
        task = asyncio.create_task(_build_shelf(http, browse_id))
        _shelves[browse_id] = task

        def done(t: asyncio.Task[tuple[list[s.UnofficialRelease], str]], k: str = browse_id) -> None:
            if _shelves.get(k) is t:
                del _shelves[k]
            if t.cancelled():
                return
            outcome = FAILED if t.exception() is not None else t.result()[1]
            if outcome == OK:
                _failures.pop(k, None)
                shelf_cache.set(k, t.result()[0])
            elif outcome == FAILED:
                _failures[k] = _failures.get(k, 0) + 1

        task.add_done_callback(done)
    return task


async def _build_shelf(http: httpx.AsyncClient, browse_id: str) -> tuple[list[s.UnofficialRelease], str]:
    """(releases, OK / FAILED / WAITING). The lookups start from the artist's name, known
    before the full artist page is built; the page's official titles are only needed to filter at
    the end."""
    page_task = asyncio.ensure_future(artist_page(browse_id))
    try:
        name = await _artist_name(browse_id, page_task)

        async def official() -> list[str]:
            page = await page_task
            return [a.title for a in page.albums + page.singles]

        waiting = unofficial.failed_recently(name)  # list_releases answers [] without trying
        releases = await unofficial.list_releases(http, name, official())
        await page_task  # a failed artist page fails the shelf, as before
    finally:
        page_task.add_done_callback(lambda t: t.cancelled() or t.exception())
    outcome = OK if releases or not unofficial.failed_recently(name) else WAITING if waiting else FAILED
    if releases or browse_id not in listed:
        listed[browse_id] = releases
    return releases, outcome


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
