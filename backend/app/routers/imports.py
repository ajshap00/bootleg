"""Playlist imports: YouTube / YT Music URLs and Spotify (Exportify) CSV."""
from __future__ import annotations

import asyncio
import re
from pathlib import PurePath
from urllib.parse import parse_qs, urlparse

from fastapi import APIRouter, Depends, File, UploadFile
from pydantic import Field

from .. import schemas as s
from .. import spotify_match as sm
from .. import youtube_service as yt
from ..auth import CurrentUser, DbSession, current_user
from ..errors import ApiError
from ..models import Playlist
from ..tracks_repo import playlist_full
from .playlists import insert_tracks

router = APIRouter(prefix="/api/import", dependencies=[Depends(current_user)])
MAX_CSV = 5 * 1024 * 1024
MAX_ROWS = 1000


class UrlBody(s.Camel):
    url: str = Field(min_length=1)


class CommitBody(s.Camel):
    name: str = Field(min_length=1, max_length=200)
    tracks: list[s.Track]


def playlist_id_from_url(url: str) -> str | None:
    url = url.strip()
    if re.fullmatch(r"(?:PL|OLAK5uy_|RD|UU|LL|FL)[A-Za-z0-9_-]{8,}", url):
        return url
    parsed = urlparse(url)
    if parsed.hostname and "youtu" in parsed.hostname:
        ids = parse_qs(parsed.query).get("list")
        if ids:
            return ids[0]
    return None


def _create(session, user_id: int | None, name: str, tracks: list[s.Track]) -> s.Playlist:  # noqa: ANN001
    pl = Playlist(user_id=user_id, name=name.strip() or "Imported playlist")  # type: ignore[arg-type]
    session.add(pl)
    session.flush()
    insert_tracks(session, pl, tracks, None)
    session.commit()
    session.refresh(pl)
    return playlist_full(session, pl)


@router.post("/youtube", response_model=s.Playlist)
async def import_youtube(body: UrlBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    pid = playlist_id_from_url(body.url)
    if not pid:
        raise ApiError(400, "that does not look like a YouTube or YouTube Music playlist URL")
    page = await yt.playlist(pid, limit=1000)
    if not page.tracks:
        raise ApiError(404, "playlist is empty or private")
    return _create(session, user.id, page.title, page.tracks)


@router.post("/spotify", response_model=s.SpotifyImportPreview)
async def import_spotify(user: CurrentUser, file: UploadFile = File(...)) -> s.SpotifyImportPreview:
    raw = await file.read(MAX_CSV + 1)
    if len(raw) > MAX_CSV:
        raise ApiError(413, "CSV must be 5 MB or smaller")
    rows = sm.parse_exportify(raw)
    if not rows:
        raise ApiError(400, "no tracks found: expected an Exportify CSV with a 'Track Name' column")
    if len(rows) > MAX_ROWS:
        raise ApiError(400, f"too many rows (max {MAX_ROWS})")
    gate = asyncio.Semaphore(4)

    async def match(i: int, row: sm.CsvRow) -> s.SpotifyMatch:
        query = s.SpotifyQuery(title=row.title, artist=row.artist, album=row.album, duration=row.duration)
        async with gate:
            try:
                found = await yt.search_songs(f"{row.title} {sm.first_artist(row.artist)}".strip())
            except yt.ExtractionError:
                found = []
        ranked = sm.rank(row, found)
        if not ranked:
            return s.SpotifyMatch(row=i, query=query, match=None, alternatives=[], confidence=0.0, needs_review=True)
        (best, conf), rest = ranked[0], ranked[1:5]
        return s.SpotifyMatch(
            row=i, query=query, match=best, alternatives=[t for t, _ in rest],
            confidence=conf, needs_review=conf < sm.REVIEW_THRESHOLD,
        )

    matches = await asyncio.gather(*(match(i, r) for i, r in enumerate(rows)))
    name = PurePath(file.filename or "Spotify import").stem or "Spotify import"
    return s.SpotifyImportPreview(name=name, matches=list(matches))


@router.post("/spotify/commit", response_model=s.Playlist)
def commit_spotify(body: CommitBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    return _create(session, user.id, body.name, body.tracks)
