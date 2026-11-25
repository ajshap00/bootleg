"""Search, artist, album, playlist, track, related and lyrics."""
from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable
from datetime import timedelta
from typing import Annotated, TypeVar

from fastapi import APIRouter, Depends, Query, Request
from pydantic import ValidationError
from sqlmodel import Session

from .. import catalog_merge as cm
from .. import custom_albums
from .. import external_cache
from .. import genres
from .. import overrides as ov
from .. import lyrics as lyrics_mod
from .. import lyrics_sync
from .. import schemas as s
from .. import soundcloud_service as sc
from .. import spotify_catalog as spc
from .. import spotify_search as ss
from .. import unreleased as unreleased_mod
from .. import youtube_service as yt
from ..auth import current_user
from ..cache import BoundedDict, TTLCache
from ..db import get_engine, run_db
from ..errors import ApiError, not_found
from ..titles import primary_artist
from ..tracks_repo import load_tracks
from ..unofficial_match import norm

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
log = logging.getLogger("bootleg.catalog")
T = TypeVar("T")

TEN_MIN = 600
DEGRADED_TTL = 30  # a search or artist page with a failed/timed-out upstream call is retried soon
UNRELEASED_DEGRADED_TTL = 3  # under the client's ~5 s refetch, which then gets the late results
search_cache: TTLCache[s.SearchResults] = TTLCache(TEN_MIN)
youtube_search_cache: TTLCache[list[s.Track]] = TTLCache(TEN_MIN)
soundcloud_search_cache: TTLCache[s.SoundCloudResults] = TTLCache(TEN_MIN)
artist_cache: TTLCache[s.ArtistPage] = TTLCache(TEN_MIN)
artist_youtube_cache: TTLCache[list[s.Track]] = TTLCache(TEN_MIN)
unreleased_cache: TTLCache[s.UnreleasedResults] = TTLCache(TEN_MIN)
album_cache: TTLCache[s.AlbumPage] = TTLCache(TEN_MIN)
# The last artist page served per id, kept past the cache TTL: Edit Details suggestions read the
# artist's releases from it and never trigger a YT call.
last_artist_pages: BoundedDict[str, s.ArtistPage] = BoundedDict(256)
playlist_cache: TTLCache[s.AlbumPage] = TTLCache(TEN_MIN)
track_cache: TTLCache[s.Track] = TTLCache(TEN_MIN)
related_cache: TTLCache[list[s.Track]] = TTLCache(TEN_MIN)
lyrics_cache: TTLCache[s.Lyrics | bool] = TTLCache(3600)
LYRICS_MISS_TTL = 600  # a miss may be a provider hiccup, so retry sooner
# The artist page starts the Unreleased shelf's lookup in the background (tests turn this off).
PREWARM_UNRELEASED = True
# ... and the unofficial (mixtapes) shelf's build, shared with the shelf's own request.
PREWARM_UNOFFICIAL = True
# ... and the From YouTube shelf's search.
PREWARM_YOUTUBE = True
# Built artist pages are stored (external_cache) and served at once after a restart: fresh for
# TEN_MIN, then served stale while an opened page rebuilds in the background, up to STORE_MAX_AGE.
PERSIST_ARTIST_PAGES = True
STORE_VERSION = 1
STORE_MAX_AGE = timedelta(days=7)
STALE_HOLD = 60  # a stale page being rebuilt is held in memory this long (the rebuild replaces it)
REFRESH_BACKOFF = 300.0  # after a failed background rebuild, before the next one for that artist
# Catalog (Spotify / Apple) merges may delay a page by at most this much after YT answered; a
# slower lookup keeps running in the background (filling its caches) and the page is cached briefly.
# A complete-looking album (YT lists every track it counts) waits only ALBUM_CATALOG_WAIT.
ALBUM_CATALOG_WAIT = 0.3
# YT says the album has more tracks than it lists (region blocks): worth waiting for the catalog.
ALBUM_INCOMPLETE_WAIT = 3.0
ARTIST_CATALOG_WAIT = 1.5
# Spotify-first search: Spotify may answer until YT Music does, or this long after the request
# started if that is later. A slower or failed Spotify serves today's YT-only results (cached briefly).
SPOTIFY_SEARCH_BUDGET = 0.6
_background: set[asyncio.Task] = set()


async def _within(seconds: float, task: asyncio.Task[T]) -> tuple[bool, T | None]:
    """(done, result) of `task` after at most `seconds`; an unfinished task keeps running.
    A failed task counts as done with no result: recomputing the page soon would cost YouTube calls
    (this IP is throttled) for a catalog that is down."""
    try:
        return True, await asyncio.wait_for(asyncio.shield(task), seconds)
    except asyncio.TimeoutError:
        _background.add(task)
        task.add_done_callback(_background.discard)
        task.add_done_callback(lambda t: t.cancelled() or t.exception())  # never "exception never retrieved"
        return False, None
    except Exception as exc:  # noqa: BLE001 - the catalog is optional: the YT page still serves
        log.info("catalog merge failed: %s", exc)
        return True, None


def _task(coro: Awaitable[T]) -> asyncio.Task[T]:
    return asyncio.ensure_future(coro)


@router.get("/search", response_model=s.SearchResults)
async def search(q: str = Query("")) -> s.SearchResults:
    q = q.strip()
    if not q:
        return s.SearchResults(query="")
    cached = search_cache.get(q.lower())
    if cached is None:
        cached, degraded = await _search_spotify_first(q)
        search_cache.set(q.lower(), cached, DEGRADED_TTL if degraded else None)
    _check_artists(cached.artists)
    out = await ov.apply_overrides(_without_empty_artists(cached))
    top = [out.top.track] if out.top is not None and out.top.track is not None else []
    lyrics_sync.enqueue([*top, *out.songs, *out.youtube], first=True)  # their "Synced" tags fill in soon
    return await _with_artist_genres(out)


ARTIST_GENRE_SCHEDULE = 10  # genre lookups one search may queue (they share the per-process cap)


def _credited_names(results: s.SearchResults) -> list[str]:
    """Every artist string the results show, in order, once each."""
    names: list[str] = []
    top = results.top
    if top is not None:
        names += [top.track.artist] if top.track is not None else []
        names += [top.artist.name] if top.artist is not None else []
        names += [top.album.artist] if top.album is not None else []
    names += [t.artist for t in results.songs] + [a.artist for a in results.albums]
    names += [a.name for a in results.artists] + [t.artist for t in results.youtube]
    return [n for n in dict.fromkeys(names) if n and n.strip()]


def _artist_genres(names: list[str]) -> tuple[dict[str, list[str]], list[str]]:
    """Cached genres per shown artist string and per its primary artist (both keys: clients split
    credits like "A & B" into names), and the primary names not cached yet."""
    primary = {n: primary_artist(n) for n in names}
    hit = genres.cached(list(primary.values()))
    out: dict[str, list[str]] = {}
    missing: dict[str, str] = {}
    for shown, name in primary.items():
        key = norm(name)
        g = hit.get(key)
        if g:
            out[shown] = g
            out.setdefault(name, g)
        elif g is None and key:
            missing.setdefault(key, name)
    return out, list(missing.values())


async def _with_artist_genres(out: s.SearchResults) -> s.SearchResults:
    """`artistGenres` added to a copy (never to the shared cached results); misses are queued."""
    names = _credited_names(out)
    if not names:
        return out
    found, missing = await run_db(_artist_genres, names)
    if missing:
        genres.schedule(missing[:ARTIST_GENRE_SCHEDULE])
    return out.model_copy(update={"artist_genres": found})


def _without_empty_artists(results: s.SearchResults) -> s.SearchResults:
    """The results minus artists whose page is known to be empty (`yt.is_empty_artist`)."""
    artists = [a for a in results.artists if not yt.is_empty_artist(a.browse_id)]
    top = results.top
    if top is not None and top.artist is not None and yt.is_empty_artist(top.artist.browse_id):
        top = None
    if len(artists) == len(results.artists) and top is results.top:
        return results
    return results.model_copy(update={"artists": artists, "top": top})


# Each YouTube artist id a search lists is opened once in the background (and again after a day):
# an empty page (`yt.is_empty_artist`) hides it from later searches.
_artists_checked: TTLCache[bool] = TTLCache(24 * 3600, max_items=4096)
ARTIST_CHECKS = 2  # at a time, so the checks never crowd out the lookups a user is waiting on
_artist_checks: tuple[asyncio.AbstractEventLoop, asyncio.Semaphore] | None = None


def _artist_check_slots() -> asyncio.Semaphore:
    """One semaphore per event loop (tests run several)."""
    global _artist_checks
    loop = asyncio.get_running_loop()
    if _artist_checks is None or _artist_checks[0] is not loop:
        _artist_checks = (loop, asyncio.Semaphore(ARTIST_CHECKS))
    return _artist_checks[1]


def _check_artists(artists: list[s.ArtistSummary]) -> None:
    for artist in artists:
        bid = artist.browse_id
        if bid.startswith("UC") and _artists_checked.get(bid) is None:
            _artists_checked.set(bid, True)
            _in_background(_task(_check_artist(bid)))


async def _check_artist(browse_id: str) -> None:
    async with _artist_check_slots():
        try:
            await unreleased_mod.fetch_artist_raw(browse_id)
        except ApiError:
            pass  # an empty page is now known (`yt.is_empty_artist`); other 404s stay listed
        except Exception:
            _artists_checked.pop(browse_id)  # failed or timed out: check again on a later search


async def _search_spotify_first(q: str) -> tuple[s.SearchResults, bool]:
    """YT Music search with Spotify's official part merged in (`spotify_search`); (results, degraded).
    Missing, slow or failing Spotify: the YT-only results, degraded so they are cached briefly."""
    start = time.monotonic()
    if spc.enabled():
        await spc.load_pause()
    # A paused Spotify (rate limit) is like none: the YT results are the full answer, cached as long
    # as YT's own state allows. Tagging them degraded re-ran five YT searches per query every 30 s.
    sp_task = _task(ss.spotify_search(q)) if spc.enabled() and spc.paused_for() == 0 else None
    sp_done: list[float] = []
    if sp_task is not None:
        sp_task.add_done_callback(lambda _t: sp_done.append(time.monotonic()))
    try:
        results, degraded = await yt.search_with_status(q)
    except BaseException:
        if sp_task is not None:
            await _within(0, sp_task)  # finishes in the background (fills the Spotify cache)
        raise
    yt_ms = (time.monotonic() - start) * 1000
    if sp_task is None:
        return results, degraded
    done, sp = await _within(max(0.0, start + SPOTIFY_SEARCH_BUDGET - time.monotonic()), sp_task)
    if not sp or not any(sp.values()):
        log.info("search %r: YT %.0f ms, Spotify %s: YT-only", q, yt_ms, "failed" if done else "too slow")
        return results, True
    sp_ms = (sp_done[0] - start) * 1000 if sp_done else -1
    results = await ss.merge(q, results, sp)
    paired, resolve = ss.counts(results, sp)
    log.info("search %r: YT %.0f ms, Spotify %.0f ms, total %.0f ms, Spotify songs paired %d, resolve-on-tap %d",
             q, yt_ms, sp_ms, (time.monotonic() - start) * 1000, paired, resolve)
    return results, degraded


@router.get("/search/youtube", response_model=list[s.Track])
async def search_youtube(q: str = Query("")) -> list[s.Track]:
    q = q.strip()
    if not q:
        return []
    cached = youtube_search_cache.get(q.lower())
    if cached is None:
        cached, degraded = await yt.search_youtube_only(q)
        youtube_search_cache.set(q.lower(), cached, DEGRADED_TTL if degraded else None)
    out = await ov.apply_overrides(cached)
    lyrics_sync.enqueue(out, first=True)  # their "Synced" tags fill in soon
    return out


@router.get("/search/soundcloud", response_model=s.SoundCloudResults)
async def search_soundcloud(q: str = Query("")) -> s.SoundCloudResults:
    q = q.strip()
    if not q:
        return s.SoundCloudResults()
    cached = soundcloud_search_cache.get(q.lower())
    if cached is None:
        tracks, sets, degraded = await sc.search(q)
        cached = s.SoundCloudResults(tracks=tracks, sets=sets)
        soundcloud_search_cache.set(q.lower(), cached, DEGRADED_TTL if degraded else None)
    out = await ov.apply_overrides(cached)
    lyrics_sync.enqueue(out.tracks, first=True)  # their "Synced" tags fill in soon
    return out


@router.get("/search/suggest", response_model=list[str])
async def suggest(q: str = Query("")) -> list[str]:
    q = q.strip()
    return await yt.suggest(q) if q else []


def _newest_first(albums: list[s.AlbumSummary]) -> list[s.AlbumSummary]:
    return sorted(albums, key=lambda a: -int(a.year) if (a.year or "").isdigit() else 1)


async def _with_catalog_albums(
    page: s.ArtistPage, early: asyncio.Task[list[dict] | None] | None, early_titles: list[str]
) -> s.ArtistPage:
    """Add official studio albums the YT page hides (region blocks: Drake's "Views", Kendrick's
    "DAMN."), from the catalog. `early`: the lookup started from the raw page's first releases
    (`early_titles`); when those confirmed no catalog artist, the full list gets its own try.
    Raises CatalogUnavailable when every provider failed."""
    shown = [a.title for a in page.albums + page.singles]
    rows = await early if early is not None else None
    if not rows and (early is None or shown != early_titles):
        rows = await cm.artist_catalog(page.name, shown)
    if not rows:
        return page
    added = cm.missing_albums(rows, shown)
    await cm.remember_artist_page(page, rows, added)
    return page.model_copy(update={"albums": _newest_first(page.albums + added)}) if added else page


def _raw_release_titles(raw: dict) -> list[str]:
    """Titles of the ~10 albums and singles the raw artist page shows."""
    return [i.get("title") or "" for key in ("albums", "singles") for i in (raw.get(key) or {}).get("results") or []]


def _in_background(task: asyncio.Task) -> None:
    _background.add(task)
    task.add_done_callback(_background.discard)
    task.add_done_callback(lambda t: t.cancelled() or t.exception())  # never "exception never retrieved"


_artist_builds: dict[str, asyncio.Task[s.ArtistPage]] = {}
_refresh_failed: dict[str, float] = {}  # browse id -> no background rebuild before (monotonic)


def store_key(browse_id: str) -> str:
    return f"artist_page:v{STORE_VERSION}:{browse_id}"


async def _stored_page(browse_id: str) -> tuple[s.ArtistPage, float] | None:
    """(stored page, age in seconds) when one younger than STORE_MAX_AGE parses."""
    if not PERSIST_ARTIST_PAGES:
        return None
    hit = await external_cache.aread_with_age(store_key(browse_id))
    if hit is None or hit[1] > STORE_MAX_AGE:
        return None
    try:
        return s.ArtistPage.model_validate(hit[0]), hit[1].total_seconds()
    except ValidationError:
        return None


async def artist_page(browse_id: str, *, refresh: bool = False) -> s.ArtistPage:
    """Cached artist page, else the stored one, else a build; one whose full album/singles list
    failed, or whose catalog merge did not finish in time, is retried soon. Concurrent misses
    (/artist, /unofficial, /artist-images) share one build.
    A stored page older than TEN_MIN is served marked `stale`; `refresh` (someone opened the page)
    also starts its rebuild in the background. Prefetches and shelves never do: home cards in view
    would otherwise fan out to YouTube."""
    cached = artist_cache.get(browse_id)
    if cached is not None:
        return cached
    if (stored := await _stored_page(browse_id)) is not None:
        page, age = stored
        last_artist_pages.setdefault(browse_id, page)
        if age < TEN_MIN:
            artist_cache.set(browse_id, page, TEN_MIN - age)
            return page
        page = page.model_copy(update={"stale": True})
        if refresh and _refresh_failed.get(browse_id, 0.0) <= time.monotonic():
            build = _build_task(browse_id)
            build.add_done_callback(lambda t, k=browse_id: _note_refresh(k, t))
            artist_cache.set(browse_id, page, STALE_HOLD)
        return page
    return await asyncio.shield(_build_task(browse_id))  # a dropped request must not cancel the shared build


def _note_refresh(browse_id: str, task: asyncio.Task[s.ArtistPage]) -> None:
    """A rebuild that failed or came back partial (throttled) is not tried again for REFRESH_BACKOFF."""
    if task.cancelled() or task.exception() is not None or task.result().stale:
        _refresh_failed[browse_id] = time.monotonic() + REFRESH_BACKOFF
    else:
        _refresh_failed.pop(browse_id, None)


def _build_task(browse_id: str) -> asyncio.Task[s.ArtistPage]:
    """The running build for `browse_id`, started when none is."""
    task = _artist_builds.get(browse_id)
    if task is None or task.get_loop() is not asyncio.get_running_loop():  # tests run several loops
        task = _task(_build_artist_page(browse_id))
        _artist_builds[browse_id] = task

        def done(t: asyncio.Task[s.ArtistPage], k: str = browse_id) -> None:
            if _artist_builds.get(k) is t:
                del _artist_builds[k]
            if not t.cancelled():
                t.exception()  # retrieved: a failure is raised to every waiter and never cached

        task.add_done_callback(done)
    return task


async def rebuild_artist_page(browse_id: str) -> s.ArtistPage:
    """Build (or join the build of) the page now, whatever is cached or stored (background warm-up)."""
    return await asyncio.shield(_build_task(browse_id))


async def _build_artist_page(browse_id: str) -> s.ArtistPage:
    start = time.monotonic()
    raw_page = await unreleased_mod.fetch_artist_raw(browse_id)
    lookup_ms = (time.monotonic() - start) * 1000
    raw, is_channel = raw_page
    early: asyncio.Task[list[dict] | None] | None = None
    early_titles: list[str] = []
    if not is_channel:
        early_titles = _raw_release_titles(raw)
        if early_titles:  # the catalog lookup runs alongside the YT fan-out below
            early = _task(cm.artist_catalog(raw.get("name") or "", early_titles))
    try:
        page, degraded, songs_failed = await yt.artist_with_status(browse_id, raw_page)
    except BaseException:
        if early is not None:
            _in_background(early)  # finishes on its own (fills the catalog caches)
        raise
    # A channel page has no releases; a failed YT grid would make every hidden album look missing.
    if not degraded and (page.albums or page.singles):
        done, merged = await _within(ARTIST_CATALOG_WAIT, _task(_with_catalog_albums(page, early, early_titles)))
        page = merged or page
        degraded = not done
    elif early is not None:
        _in_background(early)
    # The Songs playlist call failed: the page shelf (no durations) stood in. Retry soon rather
    # than serve 0:00 top songs for 10 minutes; the catalog merge above is unaffected.
    log.info("artist page %s: lookup %.0f ms, total %.0f ms%s", browse_id, lookup_ms,
             (time.monotonic() - start) * 1000, " (degraded)" if degraded or songs_failed else "")
    partial = degraded or songs_failed
    if page.albums or page.singles or browse_id not in last_artist_pages:
        last_artist_pages[browse_id] = page
    # A partial page is served marked `stale`, so the client asks again until the retry has the rest;
    # a whole stored page beats it (the failed rebuild backs off, see `_note_refresh`).
    served = page.model_copy(update={"stale": True}) if partial else page
    if partial and (stored := await _stored_page(browse_id)) is not None:
        served = stored[0].model_copy(update={"stale": True})
    artist_cache.set(browse_id, served, DEGRADED_TTL if partial else None)
    if PERSIST_ARTIST_PAGES and not partial:  # a partial page never replaces a whole one
        try:
            await external_cache.awrite(store_key(browse_id), page.model_dump(mode="json", exclude={"stale"}))
        except Exception as exc:  # noqa: BLE001 - the page still serves from memory
            log.warning("storing artist page %s failed: %s", browse_id, exc)
    return served


@router.get("/artist/{browse_id}", response_model=s.ArtistPage)
async def artist(browse_id: str, request: Request, prefetch: bool = False) -> s.ArtistPage:
    """`prefetch`: a card scrolled into view or was hovered; the page is built and cached, but the
    Unreleased shelf (five searches) and the unofficial shelf are only started for a page someone
    opens."""
    if browse_id.startswith(spc.PREFIX):
        # A Spotify artist from search: the YT artist page of that name (never a Spotify-only page).
        yt_id = await ss.youtube_artist_id(browse_id) if spc.parse_id(browse_id) else None
        if not yt_id:
            raise not_found("artist")
        browse_id = yt_id
    if not prefetch:
        _prewarm_unreleased(browse_id)
        _prewarm_unofficial(browse_id, request)
        _prewarm_youtube(browse_id)
    try:
        page = await artist_page(browse_id, refresh=not prefetch)
    except yt.ExtractionError as exc:
        if yt.is_not_found(exc):
            raise not_found("artist") from exc
        raise
    return await _with_custom_albums(await ov.apply_overrides(page))


@router.get("/artist/{browse_id}/youtube", response_model=list[s.Track])
async def artist_youtube(browse_id: str) -> list[s.Track]:
    """The artist page's "From YouTube" shelf, kept out of the page: its search takes ~1 s."""
    found = await _youtube_results(browse_id)
    lyrics_sync.enqueue(found)  # their "Synced" tags fill in over time
    return await ov.apply_overrides(found)


_youtube_jobs: dict[str, asyncio.Task[list[s.Track]]] = {}


async def _youtube_results(browse_id: str) -> list[s.Track]:
    """Cached shelf; concurrent misses share one search."""
    cached = artist_youtube_cache.get(browse_id)
    if cached is not None:
        return cached
    task = _youtube_jobs.get(browse_id)
    if task is None or task.get_loop() is not asyncio.get_running_loop():
        task = _task(_build_youtube(browse_id))
        _youtube_jobs[browse_id] = task
        task.add_done_callback(lambda t, k=browse_id: _youtube_jobs.pop(k) if _youtube_jobs.get(k) is t else None)
        task.add_done_callback(lambda t: t.cancelled() or t.exception())
    return await asyncio.shield(task)


async def _build_youtube(browse_id: str) -> list[s.Track]:
    page = await artist_page(browse_id)
    if page.from_youtube:  # a plain channel: its uploads are the page itself
        return page.from_youtube
    tracks, failed = await yt.artist_from_youtube(browse_id, page.name, {t.id for t in page.top_songs})
    artist_youtube_cache.set(browse_id, tracks, DEGRADED_TTL if failed else None)
    return tracks


def _prewarm_youtube(browse_id: str) -> None:
    if PREWARM_YOUTUBE and artist_youtube_cache.get(browse_id) is None:
        _in_background(_task(_youtube_results(browse_id)))


def _prewarm_unreleased(browse_id: str) -> None:
    """Start the Unreleased shelf alongside the artist page, so it is ready when the shelf mounts.
    Its artist lookup joins the page's (one YT call) and its run is shared with the shelf's request."""
    if PREWARM_UNRELEASED and unreleased_cache.get(browse_id) is None:
        _in_background(_task(_unreleased_results(browse_id)))


def _prewarm_unofficial(browse_id: str, request: Request) -> None:
    """Start the unofficial shelf's build alongside the artist page; the shelf's request joins it."""
    if PREWARM_UNOFFICIAL:
        from . import unofficial as unofficial_router  # it imports this module

        _in_background(_task(unofficial_router.shelf(request.app.state.http, browse_id)))


async def _with_custom_albums(page: s.ArtistPage) -> s.ArtistPage:
    """The artist page plus the custom albums users linked to this artist (never cached: they
    change with every override)."""
    real = [a.title for a in page.albums + page.singles]
    mine = await run_db(custom_albums.for_artist_session, page.browse_id, real)
    return page.model_copy(update={"custom_albums": mine}) if mine else page


@router.get("/artist/{browse_id}/unreleased", response_model=s.UnreleasedResults)
async def artist_unreleased(browse_id: str) -> s.UnreleasedResults:
    found = await _unreleased_results(browse_id)
    lyrics_sync.enqueue(found.tracks)  # their "Synced" tags fill in over time
    return await _with_linked(browse_id, found)


async def _unreleased_results(browse_id: str) -> s.UnreleasedResults:
    """Cached shelf; concurrent misses share one run (`unreleased.artist_unreleased`)."""
    cached = unreleased_cache.get(browse_id)
    if cached is None:
        tracks, degraded = await unreleased_mod.artist_unreleased(browse_id)
        cached = s.UnreleasedResults(tracks=tracks, degraded=degraded)
        ttl = UNRELEASED_DEGRADED_TTL if degraded else DEGRADED_TTL if not tracks else None
        unreleased_cache.set(browse_id, cached, ttl)
    return cached


async def _with_linked(browse_id: str, found: s.UnreleasedResults) -> s.UnreleasedResults:
    """Track overrides on the (cached) unreleased list: tracks a user linked to this artist come
    first; tracks linked to other artists only (or unlinked on purpose) leave it."""
    ovs = await ov.load()
    if not ovs:
        return found
    def linked_here(tid: str) -> bool | None:
        o = ovs.get(tid)
        return None if o is None or o.artist_ids is None else browse_id in o.artist_ids
    kept = [t for t in found.tracks if linked_here(t.id) is not False]
    have = {t.id for t in kept}
    extra_ids = [tid for tid in ovs if tid not in have and linked_here(tid)]
    stored = await run_db(_stored_tracks, extra_ids) if extra_ids else {}
    extra = [stored[tid] for tid in extra_ids if tid in stored]
    return s.UnreleasedResults(tracks=extra + ov.apply(kept, ovs), degraded=found.degraded)


def _stored_tracks(ids: list[str]) -> dict[str, s.Track]:
    with Session(get_engine()) as session:
        return load_tracks(session, ids)


@router.get("/album/{browse_id}", response_model=s.AlbumPage)
async def album(browse_id: str, request: Request) -> s.AlbumPage:
    if browse_id.startswith(ov.CUSTOM_PREFIX):  # built per request: overrides change it any time
        page = await run_db(custom_albums.page_session, browse_id)
        if page is None:
            raise not_found("album")
        return await ov.apply_overrides(page)
    if browse_id.startswith(UNOFFICIAL_PREFIX):  # a song's album link to an unofficial tape
        return await ov.apply_overrides(await _unofficial_album(request, browse_id[len(UNOFFICIAL_PREFIX):]))
    return await ov.apply_overrides(await _album(browse_id))


UNOFFICIAL_PREFIX = "unofficial:"


async def _unofficial_album(request: Request, tape_id: str) -> s.AlbumPage:
    from ..routers.unofficial import unofficial_tape  # late: that router imports this one

    tape = await unofficial_tape(tape_id, request)
    return s.AlbumPage(browse_id=UNOFFICIAL_PREFIX + tape.id, kind="mixtape", title=tape.title, artist=tape.artist,
                       year=tape.year, artwork_url=tape.artwork_url, track_count=len(tape.tracks),
                       duration=sum(t.duration for t in tape.tracks), tracks=tape.tracks)


async def _album(browse_id: str) -> s.AlbumPage:
    if browse_id.startswith("sc:"):  # a SoundCloud set saved with kind album/ep/single opens here
        sc.sc_id(browse_id)
        return await album_cache.get_or_set(browse_id, lambda: sc.set_page(browse_id))
    cached = album_cache.get(browse_id)
    if cached is not None:
        return cached
    if cm.provider_for(browse_id):  # a catalog-only album (one YT hides) from an artist page
        try:
            page = await cm.catalog_album_page(browse_id)
        except spc.SpotifyPaused as exc:
            raise ApiError(503, "Spotify is temporarily unavailable, try later", "spotify_paused") from exc
        except cm.ERRORS as exc:
            raise ApiError(502, "album catalog unavailable") from exc
        if page is None:
            raise not_found("album")
        album_cache.set(browse_id, page)
        return page
    try:
        page, complete = await _album_with_catalog(browse_id)
    except yt.ExtractionError as exc:
        if _no_such_album(exc):
            raise not_found("album") from exc
        raise
    album_cache.set(browse_id, page, None if complete else DEGRADED_TTL)
    return page


def _no_such_album(exc: yt.ExtractionError) -> bool:
    """YT Music has no album with that id (not a failed call): ytmusicapi rejects the id itself
    (YTMusicUserError), or the browse answer has no `contents` at all and its parser fails on that
    first key. A layout change fails deeper in the path and stays an upstream error (502)."""
    return yt.is_not_found(exc)


async def _album_with_catalog(browse_id: str) -> tuple[s.AlbumPage, bool]:
    """The YT album with the catalog's full tracklist merged in when YT shows fewer tracks.
    (page, complete): incomplete when the catalog lookup outlived its wait."""
    early = _task(cm.album_from_map(browse_id))  # cached mapping: runs alongside the YT call
    try:
        page = await yt.album(browse_id)
    except BaseException:
        early.cancel()
        raise
    if page.kind == "playlist":
        early.cancel()
        return page, True
    # YT lists every track it counts: a catalog lookup that outlives its wait finishes in the
    # background and the page is still cached in full.
    listed_all = page.track_count <= len(page.tracks)
    wait = ALBUM_CATALOG_WAIT if listed_all else ALBUM_INCOMPLETE_WAIT
    started = asyncio.get_running_loop().time()
    done, mapped = await _within(wait, early)
    if not done:
        return page, listed_all
    known, cat = mapped or (True, None)
    if not known:
        left = max(ALBUM_CATALOG_WAIT, wait - (asyncio.get_running_loop().time() - started))
        done, cat = await _within(left, _task(cm.album_for_page(page)))
        if not done:
            return page, listed_all
    return (cm.merge_tracks(page, cat) if cat else page), True


@router.get("/ytplaylist/{playlist_id}", response_model=s.AlbumPage)
async def ytplaylist(playlist_id: str) -> s.AlbumPage:
    if playlist_id.startswith("sc:"):  # a SoundCloud set (search "SoundCloud" shelf)
        sc.sc_id(playlist_id)
        return await ov.apply_overrides(await playlist_cache.get_or_set(playlist_id, lambda: sc.set_page(playlist_id)))
    try:
        page = await playlist_cache.get_or_set(playlist_id, lambda: yt.playlist(playlist_id))
    except yt.ExtractionError as exc:
        if yt.is_not_found(exc):
            raise not_found("playlist") from exc
        raise
    return await ov.apply_overrides(page)


@router.get("/track/{video_id}", response_model=s.Track)
async def track(video_id: str) -> s.Track:
    found = await track_cache.get_or_set(
        video_id, lambda: sc.track(video_id) if video_id.startswith("sc:") else yt.track(video_id))
    return await ov.apply_overrides(found)


@router.get("/related/{video_id}", response_model=list[s.Track])
async def related(video_id: str) -> list[s.Track]:
    if video_id.startswith("sc:"):
        try:
            return await ov.apply_overrides(await related_cache.get_or_set(video_id, lambda: sc.related(video_id)))
        except sc.SoundCloudError:  # autoplay just stops instead of erroring
            return []
    return await ov.apply_overrides(await related_cache.get_or_set(video_id, lambda: yt.related(video_id)))


@router.get("/lyrics", response_model=s.Lyrics)
async def lyrics(
    request: Request,
    videoId: str | None = None,
    title: str | None = None,
    artist: str | None = None,
    duration: Annotated[float | None, Query(ge=0, le=86400, allow_inf_nan=False)] = None,
) -> s.Lyrics:
    # The length is in the key: whether synced lines fit (`lyrics.synced_fits`) depends on it.
    key = f"{videoId}|{title}|{artist}|{round(duration) if duration else ''}"
    cached = lyrics_cache.get(key)
    if cached is None:
        found, complete, timing = await lyrics_mod.lookup_lyrics(request.app.state.http, videoId, title, artist, duration)
        cached = found or False
        # Plain text after a provider timed out may have a synced version next time: retry sooner.
        lyrics_cache.set(key, cached, None if found and (found.synced or complete) else LYRICS_MISS_TTL)
        if videoId and (complete or timing):  # the row's "Synced" tag (`lyrics_sync`)
            await lyrics_sync.record(videoId, timing)
    if cached is False:
        raise not_found("lyrics")
    return cached  # type: ignore[return-value]


@router.post("/lyrics/synced", response_model=s.SyncedLyricsIds)
async def lyrics_synced(body: s.SyncedLyricsQuery) -> s.SyncedLyricsIds:
    """Of these tracks, the ones known to have synced lyrics that line up (stored lookups only:
    never calls a lyrics provider; a track not looked up yet is left out, and queued for the
    paced background warm-up so its tag can appear on a later visit)."""
    ids = await lyrics_sync.synced_ids([(t.video_id, t.duration) for t in body.tracks])
    lyrics_sync.enqueue_jobs([
        lyrics_sync.Job(t.video_id, t.title, t.artist, t.duration)
        for t in body.tracks
        if t.title and t.artist and t.video_id not in ids
    ], first=True)
    return s.SyncedLyricsIds(ids=ids)
