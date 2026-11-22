"""Search, artist, album, playlist, track, related and lyrics."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from .. import lyrics as lyrics_mod
from .. import schemas as s
from .. import youtube_service as yt
from ..auth import current_user
from ..cache import TTLCache
from ..errors import not_found

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])

TEN_MIN = 600
search_cache: TTLCache[s.SearchResults] = TTLCache(TEN_MIN)
artist_cache: TTLCache[s.ArtistPage] = TTLCache(TEN_MIN)
album_cache: TTLCache[s.AlbumPage] = TTLCache(TEN_MIN)
playlist_cache: TTLCache[s.AlbumPage] = TTLCache(TEN_MIN)
lyrics_cache: TTLCache[s.Lyrics | bool] = TTLCache(3600)


@router.get("/search", response_model=s.SearchResults)
async def search(q: str = Query("")) -> s.SearchResults:
    q = q.strip()
    if not q:
        return s.SearchResults(query="")
    return await search_cache.get_or_set(q.lower(), lambda: yt.search(q))


@router.get("/search/suggest", response_model=list[str])
async def suggest(q: str = Query("")) -> list[str]:
    q = q.strip()
    return await yt.suggest(q) if q else []


@router.get("/artist/{browse_id}", response_model=s.ArtistPage)
async def artist(browse_id: str) -> s.ArtistPage:
    return await artist_cache.get_or_set(browse_id, lambda: yt.artist(browse_id))


@router.get("/album/{browse_id}", response_model=s.AlbumPage)
async def album(browse_id: str) -> s.AlbumPage:
    return await album_cache.get_or_set(browse_id, lambda: yt.album(browse_id))


@router.get("/ytplaylist/{playlist_id}", response_model=s.AlbumPage)
async def ytplaylist(playlist_id: str) -> s.AlbumPage:
    return await playlist_cache.get_or_set(playlist_id, lambda: yt.playlist(playlist_id))


@router.get("/track/{video_id}", response_model=s.Track)
async def track(video_id: str) -> s.Track:
    return await yt.track(video_id)


@router.get("/related/{video_id}", response_model=list[s.Track])
async def related(video_id: str) -> list[s.Track]:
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
