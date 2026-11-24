"""Unofficial releases: list MusicBrainz mixtapes and resolve one into something playable."""
from __future__ import annotations

import asyncio
import contextlib
import inspect
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import timedelta
from urllib.parse import quote

import httpx

from . import attribution
from . import external_cache
from . import genius
from . import musicbrainz as mb
from . import schemas as s
from . import soundcloud_service as sc
from . import unofficial_match as um
from . import wikipedia
from . import youtube_service as yt
from .cache import BoundedDict
from .db import run_db
from .overrides import album_key
from .routers import mixtape

log = logging.getLogger("bootleg.unofficial")

TRACK_CONCURRENCY = 3
FULL_VIDEO_TRIES = 3
SC_SET_TRIES = 2
SC_MIN_PLAYABLE = 0.5  # a set whose tracks are mostly Go+ previews / DRM is not the tape
TRACK_SOURCES = ("soundcloud", "ytdlp", "ytm_videos")  # per-track search order
_inflight: dict[str, asyncio.Task[s.UnofficialTape]] = {}


def artwork(rgid: str) -> str:
    return s.proxy_url(f"https://coverartarchive.org/release-group/{rgid}/front-250") or ""


MB_FAILURE_TTL = 60.0  # a failed MusicBrainz list is not retried (~10 s of backoff) for a minute
_mb_failed: BoundedDict[str, float] = BoundedDict(256)  # artist key -> retry after (monotonic)

# An artist's sources (MusicBrainz groups, Genius projects, Wikipedia lists) are stored as one row,
# served while fresh, served stale while a background refresh runs, and rebuilt by the warm-up
# shortly before they expire. Only the per-page parts (official titles, the streaming check) run
# per request.
SOURCES_CACHE_VERSION = 1
SOURCES_TTL = mb.TTL
WARM_REFRESH_AGE = SOURCES_TTL - timedelta(days=1)
REFRESH_RETRY = 600.0  # a stale row whose refresh failed (or came back partial) is served this long first
_sources_jobs: dict[str, asyncio.Task[dict | None]] = {}
_refresh_after: BoundedDict[str, float] = BoundedDict(256)  # artist key -> next refresh try (monotonic)


async def list_releases(
    client: httpx.AsyncClient, artist_name: str, official_titles: list[str] | Awaitable[list[str]]
) -> list[s.UnofficialRelease]:
    """`official_titles` may be awaitable: the sources lookup starts at once and the titles are only
    needed after it. MusicBrainz calls stay serialized (its rate gate); Genius starts at once and
    Wikipedia as soon as the MusicBrainz artist is known, alongside the remaining browses."""
    failed_key = _key(artist_name)
    official_later = official_titles if inspect.isawaitable(official_titles) else None
    official: list[str] = [] if official_later is not None else list(official_titles)  # type: ignore[arg-type]
    try:
        if _mb_failed.get(failed_key, 0.0) > time.monotonic():
            return []
        try:
            src = await sources(client, artist_name)
        except mb.MusicBrainzError as exc:
            log.warning("unofficial list for %r failed: %s", artist_name, exc)
            _mb_failed[failed_key] = time.monotonic() + MB_FAILURE_TTL
            return []
        if src is None:
            return []
        if official_later is not None:
            later, official_later = official_later, None
            official = await later
    finally:
        if official_later is not None:
            _drop(official_later)
    groups, extra, projects = src["groups"], src["extra"], src["projects"]
    wiki_titles, free_titles = src["wiki"], src["free"]
    kept = um.filter_release_groups(groups, official, wiki_titles)
    own_projects = [p["title"] for p in projects if um.norm(p.get("artist")) == um.norm(artist_name)]
    extras = um.extra_releases(extra, own_projects + (wiki_titles or []), official, [g["title"] for g in kept])
    # Any MusicBrainz group title (even a dropped one) is not offered again from Genius.
    listed = [g["title"] for g in kept + extras] + [g["title"] for g in groups]
    genius_extras = um.genius_only(projects, artist_name, free_titles, official, listed)
    # The artist page's album list is sometimes cut short (YT Music errors), so the new kinds of
    # projects are also checked against a YT Music album search before they are listed.
    on_streaming = await _on_streaming(artist_name, [g["title"] for g in extras] + [p["title"] for p in genius_extras])
    out = [
        s.UnofficialRelease(id=g["id"], title=g["title"], year=(g["first-release-date"] or "")[:4] or None,
                            artwork_url=artwork(g["id"]))
        for g in kept + [g for g in extras if g["title"] not in on_streaming]
    ] + [
        s.UnofficialRelease(id=f"genius:{p['id']}", title=p["title"], year=p.get("year"),
                            artwork_url=s.proxy_url(p.get("cover")) or None)
        for p in genius_extras if p["title"] not in on_streaming
    ]
    # newest first, undated last
    out.sort(key=lambda r: r.year or "", reverse=True)
    return sorted(out, key=lambda r: not r.year)


def failed_recently(artist_name: str) -> bool:
    """Whether this artist's MusicBrainz list failed within MB_FAILURE_TTL (lists come back empty)."""
    return _mb_failed.get(_key(artist_name), 0.0) > time.monotonic()


def _drop(awaitable: Awaitable) -> None:
    """An awaitable nobody will await: a coroutine is closed, a task's outcome is retrieved."""
    if inspect.iscoroutine(awaitable):
        awaitable.close()
    elif isinstance(awaitable, asyncio.Future):
        awaitable.add_done_callback(lambda f: f.cancelled() or f.exception())


def _sources_key(artist_name: str) -> str:
    return f"unofficial:sources:v{SOURCES_CACHE_VERSION}:{_key(artist_name)}"


async def sources(client: httpx.AsyncClient, artist_name: str) -> dict | None:
    """The artist's sources ({mbid, groups, extra, wiki, free, projects}; None when MusicBrainz
    has no such artist). A stored row past SOURCES_TTL is served as is while a background refresh
    runs. Raises MusicBrainzError when there is no row and MusicBrainz fails."""
    hit = await run_db(external_cache.read_with_age, _sources_key(artist_name))
    if hit is not None:
        value, age = hit
        if age > SOURCES_TTL and _refresh_after.get(_key(artist_name), 0.0) <= time.monotonic():
            _refresh_after[_key(artist_name)] = time.monotonic() + REFRESH_RETRY
            _sources_job(client, artist_name, background=True, bypass=True)
        return value["v"]
    return await asyncio.shield(_sources_job(client, artist_name, background=False, bypass=False))


async def warm(client: httpx.AsyncClient, artist_name: str) -> bool:
    """Rebuild the artist's sources when missing or due to expire within a day, at background
    priority; True when it did. Raises MusicBrainzError."""
    hit = await run_db(external_cache.read_with_age, _sources_key(artist_name))
    if hit is not None and hit[1] <= WARM_REFRESH_AGE:
        return False
    # A missing row is built from whatever component rows are still fresh.
    await asyncio.shield(_sources_job(client, artist_name, background=True, bypass=hit is not None))
    return True


def _sources_job(
    client: httpx.AsyncClient, artist_name: str, *, background: bool, bypass: bool
) -> asyncio.Task[dict | None]:
    """The running sources build for this artist, started when none is (one per artist)."""
    key = _key(artist_name)
    task = _sources_jobs.get(key)
    if task is None or task.get_loop() is not asyncio.get_running_loop():  # tests run several loops
        task = asyncio.create_task(_build_sources(client, artist_name, background, bypass))
        _sources_jobs[key] = task
        task.add_done_callback(lambda t: _sources_jobs.pop(key) if _sources_jobs.get(key) is t else None)
        task.add_done_callback(lambda t: t.cancelled() or t.exception())  # waiters still get the error
    return task


async def _build_sources(client: httpx.AsyncClient, artist_name: str, background: bool, bypass: bool) -> dict | None:
    """`background`: at background MusicBrainz priority (nobody waits on it). `bypass`: every
    source is fetched again (replacing a row: its component rows are about as old)."""
    with contextlib.ExitStack() as stack:
        if background:
            stack.enter_context(mb.background())
        if bypass:
            stack.enter_context(external_cache.refreshing())
        try:
            return await _fetch_sources(client, artist_name)
        except mb.MusicBrainzError as exc:
            if background:  # a request logs its own failure
                log.warning("unofficial sources refresh for %r failed: %s", artist_name, exc)
            raise


async def _fetch_sources(client: httpx.AsyncClient, artist_name: str) -> dict | None:
    projects_task = asyncio.ensure_future(_genius_projects(client, artist_name))
    wiki_task: asyncio.Future | None = None
    try:
        mbid = await mb.find_artist(client, artist_name)
        if mbid:
            await mb.artist_lookup(client, mbid)  # Wikipedia needs its wikidata link; the groups come with it
            wiki_task = asyncio.ensure_future(_wiki_titles(client, artist_name, mbid))
            groups = await mb.list_mixtapes(client, mbid)
            (wiki_titles, free_titles), wiki_ok = await wiki_task
            projects, genius_ok = await projects_task
            own = [p["title"] for p in projects if um.norm(p.get("artist")) == um.norm(artist_name)]
            extra, extra_ok = await _extra_groups(client, mbid, own + (wiki_titles or []))
    finally:
        for task in (projects_task, wiki_task):
            if task is not None:
                task.cancel()  # no-op for finished ones; a failure or early return drops the rest
    if not mbid:
        found = None
    else:
        found = {"mbid": mbid, "groups": groups, "extra": extra, "wiki": wiki_titles, "free": free_titles,
                 "projects": projects}
        if not (wiki_ok and genius_ok and extra_ok):  # a hiccup must not pin a partial list for 7 days
            return found
    await external_cache.awrite(_sources_key(artist_name), {"v": found})
    return found


STREAMING_CHECK_SECONDS = 6.0
_streaming_refresh: set[str] = set()  # stale streaming-check keys being searched again


def _key(text: str) -> str:
    """`norm`, or the casefolded text when norm leaves nothing (non-Latin, punctuation-only names),
    so two such names never share one cache entry."""
    return um.norm(text) or album_key(text)


async def _on_streaming(artist: str, titles: list[str]) -> set[str]:
    """Titles a YT Music album search finds as the artist's album. Answers cached 7 days (an older
    answer is served while it is checked again); a failed or slow search keeps the title (resolving
    it still finds the album) and is not cached."""
    async def one(title: str) -> bool:
        key = f"unofficial:streaming:v1:{_key(artist)}:{_key(title)}"
        if (hit := await run_db(external_cache.read_with_age, key)) is not None:
            if hit[1] > mb.TTL and key not in _streaming_refresh:  # stale: served, checked again behind it
                _streaming_refresh.add(key)
                task = asyncio.create_task(search(title, key))
                task.add_done_callback(lambda t: (_streaming_refresh.discard(key), t.cancelled() or t.exception()))
            return bool(hit[0]["v"])
        return await search(title, key)

    async def search(title: str, key: str) -> bool:
        try:
            albums = await asyncio.wait_for(yt.search_albums(f"{artist} {title}"), STREAMING_CHECK_SECONDS)
        except (yt.ExtractionError, TimeoutError) as exc:
            log.info("streaming check for %r failed: %s", title, exc)
            return False
        found = any(um.is_streaming_album(title, artist, a.title, a.artist) for a in albums)
        await run_db(mb.write_cache, key, {"v": found})
        return found

    flags = await asyncio.gather(*(one(t) for t in titles))
    return {t for t, f in zip(titles, flags) if f}


async def _extra_groups(client: httpx.AsyncClient, mbid: str, corroborating: list[str]) -> tuple[list[dict], bool]:
    """(EP/album groups outside Mixtape/Street for `um.extra_releases`, ok). A promo group counts
    only when a second source lists its title, so with none the browses are skipped; the EP browse
    only serves a corroborated promo part of a numbered series."""
    if not corroborating:
        return [], True
    try:
        promo = await mb.list_promo_groups(client, mbid)
        if not um.needs_eps(promo, corroborating):
            return promo, True
        ids = {g["id"] for g in promo}
        return [*promo, *(g for g in await mb.list_ep_groups(client, mbid) if g["id"] not in ids)], True
    except mb.MusicBrainzError as exc:
        log.warning("MusicBrainz EP/promo groups for %s failed: %s", mbid, exc)
        return [], False


async def _genius_projects(client: httpx.AsyncClient, artist_name: str) -> tuple[list[dict], bool]:
    try:
        return await genius.artist_projects(client, artist_name), True
    except genius.GeniusError as exc:
        log.warning("Genius projects for %r failed: %s", artist_name, exc)
        return [], False


async def _wiki_titles(
    client: httpx.AsyncClient, artist_name: str, mbid: str
) -> tuple[tuple[list[str] | None, list[str]], bool]:
    """((Wikipedia mixtape titles or None, free/promo titles), ok); (None, []) when off or failing."""
    if not wikipedia.enabled():
        return (None, []), True
    try:
        qid = await mb.wikidata_id(client, mbid)
        return (await wikipedia.mixtape_list(client, qid), await wikipedia.free_list(client, qid)), True
    except (mb.MusicBrainzError, wikipedia.WikipediaError) as exc:  # fall back to MusicBrainz status alone
        log.warning("Wikipedia mixtape list for %r failed: %s", artist_name, exc)
        return (None, []), False


class ReleaseNotFound(Exception):
    """MusicBrainz has no release group with this id."""


class _Transient:
    """Set when a lookup failed for a temporary reason, so the result must not be cached."""

    def __init__(self) -> None:
        self.hit = False


async def resolve(client: httpx.AsyncClient, rgid: str) -> s.UnofficialTape:
    """Cached 7 days; concurrent identical resolves share one run."""
    key = f"unofficial:tape:v2:{rgid}"  # v2: SoundCloud tiers
    if (hit := await run_db(mb.read_cache, key)) is not None:
        return s.UnofficialTape.model_validate(hit)
    task = _inflight.get(key)
    if task is None:
        task = asyncio.create_task(_resolve_and_store(client, rgid, key))
        _inflight[key] = task
        task.add_done_callback(lambda _t: _inflight.pop(key, None))
    return await asyncio.shield(task)


async def _resolve_and_store(client: httpx.AsyncClient, rgid: str, key: str) -> s.UnofficialTape:
    flaky = _Transient()
    tape = await _resolve(client, rgid, flaky)
    if not flaky.hit:  # a hiccup must not pin a wrong answer for 7 days
        await run_db(mb.write_cache, key, tape.model_dump(by_alias=True))
    return tape


async def _source(client: httpx.AsyncClient, tape_id: str) -> tuple[s.UnofficialTape, list[dict]]:
    """The tape's header and tracklist ([{title, length}], 0 = unknown) from MusicBrainz or Genius."""
    if tape_id.startswith("genius:"):
        info = await genius.album(client, int(tape_id.split(":", 1)[1]))
        if not info:
            raise ReleaseNotFound(tape_id)
        base = s.UnofficialTape(id=tape_id, title=info["title"], artist=info["artist"], year=info.get("year"),
                                artwork_url=s.proxy_url(info.get("cover")) or None, status="not_found")
        return base, [{"title": t, "length": 0.0} for t in info.get("tracks") or []]
    info = await mb.release_group(client, tape_id)
    if not info:
        raise ReleaseNotFound(tape_id)
    base = s.UnofficialTape(id=tape_id, title=info["title"], artist=info["artist"], year=info.get("year"),
                            artwork_url=artwork(tape_id), status="not_found")
    return base, await mb.tracklist(client, tape_id)


async def _resolve(client: httpx.AsyncClient, rgid: str, flaky: _Transient) -> s.UnofficialTape:
    base, tracks = await _source(client, rgid)
    title, artist = base.title, base.artist
    total = sum(t["length"] for t in tracks) if tracks and all(t["length"] for t in tracks) else 0.0

    query = f"{artist} {title}"
    albums, sc_sets, sc_uploads = await asyncio.gather(
        _youtube(yt.search_albums(query), flaky), _soundcloud(sc.set_candidates(query), flaky),
        _soundcloud(sc.track_candidates(query), flaky),
    )
    for a in albums:
        if um.is_streaming_album(title, artist, a.title, a.artist):
            return base.model_copy(update={"status": "streaming", "album_browse_id": a.browse_id})

    # Unofficial material: SoundCloud first (a set of the tape, then one full-length upload), then YouTube.
    for raw in um.pick_sets(title, artist, len(tracks), total, sc_sets)[:SC_SET_TRIES]:
        found = await _set_tracks(raw, flaky)
        if found and len(found) >= SC_MIN_PLAYABLE * (raw.get("track_count") or len(found)):
            return base.model_copy(update={
                "status": "assembled", "tracks": [t.model_copy(update={"album": title}) for t in found],
            })
    for cand in um.pick_full_videos(title, artist, total, sc_uploads)[:FULL_VIDEO_TRIES]:
        if await _has_tracklist(cand.id, flaky):
            return base.model_copy(update={"status": "video", "video_id": cand.id})

    cands = await _youtube(yt.find_full_video_candidates(artist, title), flaky)
    for cand in um.pick_full_videos(title, artist, total, cands)[:FULL_VIDEO_TRIES]:
        if await _has_tracklist(cand.id, flaky):
            return base.model_copy(update={"status": "video", "video_id": cand.id})

    return await _assemble(base, tracks, flaky)


async def _soundcloud(lookup: Awaitable[list], flaky: _Transient) -> list:
    """A SoundCloud search that may fail: [] and a non-cacheable result instead of an error."""
    try:
        return await lookup
    except sc.SoundCloudError as exc:
        log.warning("SoundCloud lookup failed: %s", exc)
        flaky.hit = True
        return []


async def _youtube(lookup: Awaitable[list], flaky: _Transient) -> list:
    """A YouTube/YT Music lookup that may fail (403 throttling, empty answers): [] and a non-cacheable
    result, so the per-track steps still run."""
    try:
        return await lookup
    except yt.ExtractionError as exc:
        log.warning("YouTube lookup failed: %s", exc)
        flaky.hit = True
        return []


async def _set_tracks(raw: dict, flaky: _Transient) -> list[s.Track]:
    try:
        return (await sc.set_tracks(f"sc:{raw['id']}"))[1]
    except sc.SoundCloudError as exc:
        log.warning("SoundCloud set %s failed: %s", raw.get("id"), exc)
        flaky.hit = True
        return []


async def _has_tracklist(video_id: str, flaky: _Transient) -> bool:
    try:
        return bool((await mixtape.build(video_id)).entries)
    except yt.ExtractionError as exc:
        log.warning("mixtape detection failed for %s: %s", video_id, exc)
        flaky.hit = True
        return False


async def _search_with_retry(query: str, source: str) -> list[um.Candidate]:
    if source == "soundcloud":  # fast and consistent: no retry
        return await sc.track_candidates(query, 8)
    cands = await yt.search_track_candidates(query, source)
    return cands or await yt.search_track_candidates(query, source)


async def _match_track(artist: str, title: str, length: float, blocked: set[str]) -> um.Candidate | None:
    """SoundCloud first, then yt-dlp, then YT Music videos. A source that errors (e.g. YouTube 403
    throttling) is skipped for the rest of the tape so one block does not cost dozens more requests."""
    query = f"{artist} {title}"
    error: yt.ExtractionError | None = None
    for source in TRACK_SOURCES:
        if source in blocked:
            continue
        try:
            found = um.pick_track(artist, title, length, await _search_with_retry(query, source))
        except yt.ExtractionError as exc:
            blocked.add(source)
            error = exc
            continue
        if found:
            return found
    if error and len(blocked) == len(TRACK_SOURCES):
        raise error
    return None


async def _assemble(base: s.UnofficialTape, tracks: list[dict], flaky: _Transient) -> s.UnofficialTape:
    sem = asyncio.Semaphore(TRACK_CONCURRENCY)
    failures = 0
    blocked: set[str] = set()

    async def one(t: dict) -> um.Candidate | None:
        nonlocal failures
        async with sem:
            try:
                return await _match_track(base.artist, t["title"], t["length"], blocked)
            except yt.ExtractionError as exc:
                failures += 1
                log.warning("track search failed for %r: %s", t["title"], exc)
                return None

    found = await asyncio.gather(*(one(t) for t in tracks))
    if tracks and failures == len(tracks):
        raise yt.ExtractionError("YouTube track search failed")
    if failures or blocked:
        flaky.hit = True
    hits = [c for c in found if c and c.track]
    matched = await attribution.attribute(
        [c.track.model_copy(update={"album": base.title}) for c in hits if c.track],
        {c.id: attribution.Evidence(channel=c.channel) for c in hits},
    )
    missing = [t["title"] for t, c in zip(tracks, found) if not (c and c.track)]
    if not matched:
        return base.model_copy(update={"missing": missing})
    return base.model_copy(update={"status": "assembled", "tracks": matched, "missing": missing})
