"""Search, artist, album, playlist, track, related and lyrics."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from .. import lyrics as lyrics_mod
from .. import schemas as s
from .. import soundcloud_service as sc
from .. import unreleased as unreleased_mod
from .. import youtube_service as yt
from ..auth import current_user
from ..cache import TTLCache
from ..errors import not_found

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])

TEN_MIN = 600
DEGRADED_TTL = 30  # a search or artist page with a failed/timed-out upstream call is retried soon
UNRELEASED_DEGRADED_TTL = 3  # under the client's ~5 s refetch, which then gets the late results
search_cache: TTLCache[s.SearchResults] = TTLCache(TEN_MIN)
youtube_search_cache: TTLCache[list[s.Track]] = TTLCache(TEN_MIN)
soundcloud_search_cache: TTLCache[s.SoundCloudResults] = TTLCache(TEN_MIN)
artist_cache: TTLCache[s.ArtistPage] = TTLCache(TEN_MIN)
unreleased_cache: TTLCache[s.UnreleasedResults] = TTLCache(TEN_MIN)
album_cache: TTLCache[s.AlbumPage] = TTLCache(TEN_MIN)
playlist_cache: TTLCache[s.AlbumPage] = TTLCache(TEN_MIN)
lyrics_cache: TTLCache[s.Lyrics | bool] = TTLCache(3600)


@router.get("/search", response_model=s.SearchResults)
async def search(q: str = Query("")) -> s.SearchResults:
    q = q.strip()
    if not q:
        return s.SearchResults(query="")
    cached = search_cache.get(q.lower())
    if cached is None:
        cached, degraded = await yt.search_with_status(q)
        search_cache.set(q.lower(), cached, DEGRADED_TTL if degraded else None)
    return cached


@router.get("/search/youtube", response_model=list[s.Track])
async def search_youtube(q: str = Query("")) -> list[s.Track]:
    q = q.strip()
    if not q:
        return []
    cached = youtube_search_cache.get(q.lower())
    if cached is None:
        cached, degraded = await yt.search_youtube_only(q)
        youtube_search_cache.set(q.lower(), cached, DEGRADED_TTL if degraded else None)
    return cached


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
    return cached


@router.get("/search/suggest", response_model=list[str])
async def suggest(q: str = Query("")) -> list[str]:
    q = q.strip()
    return await yt.suggest(q) if q else []


async def artist_page(browse_id: str) -> s.ArtistPage:
    """Cached artist page; one whose full album/singles list failed is retried soon."""
    cached = artist_cache.get(browse_id)
    if cached is None:
        cached, degraded = await yt.artist_with_status(browse_id)
        artist_cache.set(browse_id, cached, DEGRADED_TTL if degraded else None)
    return cached


@router.get("/artist/{browse_id}", response_model=s.ArtistPage)
async def artist(browse_id: str) -> s.ArtistPage:
    return await artist_page(browse_id)


@router.get("/artist/{browse_id}/unreleased", response_model=s.UnreleasedResults)
async def artist_unreleased(browse_id: str) -> s.UnreleasedResults:
    cached = unreleased_cache.get(browse_id)
    if cached is None:
        tracks, degraded = await unreleased_mod.artist_unreleased(browse_id)
        cached = s.UnreleasedResults(tracks=tracks, degraded=degraded)
        ttl = UNRELEASED_DEGRADED_TTL if degraded else DEGRADED_TTL if not tracks else None
        unreleased_cache.set(browse_id, cached, ttl)
    return cached


@router.get("/album/{browse_id}", response_model=s.AlbumPage)
async def album(browse_id: str) -> s.AlbumPage:
    if browse_id.startswith("sc:"):  # a SoundCloud set saved with kind album/ep/single opens here
        sc.sc_id(browse_id)
        return await album_cache.get_or_set(browse_id, lambda: sc.set_page(browse_id))
    return await album_cache.get_or_set(browse_id, lambda: yt.album(browse_id))


@router.get("/ytplaylist/{playlist_id}", response_model=s.AlbumPage)
async def ytplaylist(playlist_id: str) -> s.AlbumPage:
    if playlist_id.startswith("sc:"):  # a SoundCloud set (search "SoundCloud" shelf)
        sc.sc_id(playlist_id)
        return await playlist_cache.get_or_set(playlist_id, lambda: sc.set_page(playlist_id))
    return await playlist_cache.get_or_set(playlist_id, lambda: yt.playlist(playlist_id))


@router.get("/track/{video_id}", response_model=s.Track)
async def track(video_id: str) -> s.Track:
    return await (sc.track(video_id) if video_id.startswith("sc:") else yt.track(video_id))


@router.get("/related/{video_id}", response_model=list[s.Track])
async def related(video_id: str) -> list[s.Track]:
    if video_id.startswith("sc:"):
        try:
            return await sc.related(video_id)
        except sc.SoundCloudError:  # autoplay just stops instead of erroring
            return []
    return await yt.related(video_id)


@router.get("/lyrics", response_model=s.Lyrics)
async def lyrics(
    request: Request,
    videoId: str | None = None,
    title: str | None = None,
    artist: str | None = None,
    duration: float | None = None,
) -> s.Lyrics:
    key = f"{videoId}|{title}|{artist}"
    cached = lyrics_cache.get(key)
    if cached is None:
        cached = await lyrics_mod.find_lyrics(request.app.state.http, videoId, title, artist, duration) or False
        lyrics_cache.set(key, cached)
    if cached is False:
        raise not_found("lyrics")
    return cached  # type: ignore[return-value]
