"""Playlist CRUD, ordering and covers (per user)."""
from __future__ import annotations

import secrets

from fastapi import APIRouter, Depends, File, UploadFile
from pydantic import Field
from sqlalchemy import update
from sqlmodel import Session, select

from .. import attribution
from .. import schemas as s
from ..auth import CurrentUser, DbSession, current_user
from ..config import settings
from ..db import run_db
from ..errors import ApiError, not_found
from ..models import Playlist, PlaylistEntry, ShareRow, utcnow
from ..tracks_repo import playlist_full, playlist_summary, upsert_track

router = APIRouter(prefix="/api/playlists", dependencies=[Depends(current_user)])
MAX_COVER = 5 * 1024 * 1024


class CreateBody(s.Camel):
    name: str = Field(min_length=1, max_length=200)
    tracks: list[s.Track] = []


class PatchBody(s.Camel):
    name: str | None = Field(default=None, min_length=1, max_length=200)


class AddTracksBody(s.Camel):
    tracks: list[s.Track]
    position: int | None = None


class OrderBody(s.Camel):
    entry_ids: list[int]


def _own(session: Session, user_id: int | None, playlist_id: int) -> Playlist:
    pl = session.get(Playlist, playlist_id)
    if pl is None or pl.user_id != user_id:
        raise not_found("playlist")
    return pl


def _entries(session: Session, playlist_id: int) -> list[PlaylistEntry]:
    return list(
        session.exec(
            select(PlaylistEntry).where(PlaylistEntry.playlist_id == playlist_id)
            .order_by(PlaylistEntry.position, PlaylistEntry.id)  # type: ignore[arg-type]
        ).all()
    )


def _renumber(session: Session, entries: list[PlaylistEntry]) -> None:
    for i, e in enumerate(entries):
        if e.position != i:
            e.position = i
            session.add(e)


def insert_tracks(session: Session, pl: Playlist, tracks: list[s.Track], position: int | None) -> None:
    for t in tracks:
        upsert_track(session, t)
    session.flush()
    entries = _entries(session, pl.id)  # type: ignore[arg-type]
    at = len(entries) if position is None else max(0, min(position, len(entries)))
    new = [PlaylistEntry(playlist_id=pl.id, track_id=t.id) for t in tracks]  # type: ignore[arg-type]
    session.add_all(new)
    session.flush()
    entries[at:at] = new
    _renumber(session, entries)
    pl.updated_at = utcnow()
    session.add(pl)


@router.get("", response_model=list[s.PlaylistSummary])
def list_playlists(user: CurrentUser, session: DbSession) -> list[s.PlaylistSummary]:
    rows = session.exec(
        select(Playlist).where(Playlist.user_id == user.id).order_by(Playlist.updated_at.desc())  # type: ignore[attr-defined]
    ).all()
    return [playlist_summary(session, p) for p in rows]


@router.post("", response_model=s.Playlist)
async def create_playlist(body: CreateBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    user_id = user.id
    body.tracks = await attribution.attribute(body.tracks)  # before any write: the cache uses its own connection

    def write() -> s.Playlist:
        pl = Playlist(user_id=user_id, name=body.name.strip() or "Untitled")  # type: ignore[arg-type]
        session.add(pl)
        session.flush()
        if body.tracks:
            insert_tracks(session, pl, body.tracks, None)
        session.commit()
        session.refresh(pl)
        return playlist_full(session, pl)

    return await run_db(write)


@router.get("/{playlist_id}", response_model=s.Playlist)
def get_playlist(playlist_id: int, user: CurrentUser, session: DbSession) -> s.Playlist:
    return playlist_full(session, _own(session, user.id, playlist_id))


@router.patch("/{playlist_id}", response_model=s.Playlist)
def rename_playlist(playlist_id: int, body: PatchBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    pl = _own(session, user.id, playlist_id)
    if body.name is not None:
        pl.name = body.name.strip() or pl.name
        pl.updated_at = utcnow()
        session.add(pl)
        session.commit()
        session.refresh(pl)
    return playlist_full(session, pl)


@router.delete("/{playlist_id}")
def delete_playlist(playlist_id: int, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    pl = _own(session, user.id, playlist_id)
    for e in _entries(session, playlist_id):
        session.delete(e)
    for share in session.exec(select(ShareRow).where(ShareRow.playlist_id == playlist_id)).all():
        session.delete(share)
    # Ids are reused by SQLite: a share must not keep pointing at a deleted copy.
    session.execute(update(ShareRow).where(ShareRow.accepted_playlist_id == playlist_id).values(accepted_playlist_id=None))  # type: ignore[arg-type]
    session.flush()  # children first: the tables declare FKs but no ORM relationships
    _remove_cover_file(pl)
    session.delete(pl)
    session.commit()
    return {"ok": True}


@router.post("/{playlist_id}/tracks", response_model=s.Playlist)
async def add_tracks(playlist_id: int, body: AddTracksBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    user_id = user.id
    body.tracks = await attribution.attribute(body.tracks)  # cache-only, like history and likes

    def write() -> s.Playlist:
        pl = _own(session, user_id, playlist_id)
        insert_tracks(session, pl, body.tracks, body.position)
        session.commit()
        session.refresh(pl)
        return playlist_full(session, pl)

    return await run_db(write)


@router.delete("/{playlist_id}/tracks/{entry_id}", response_model=s.Playlist)
def remove_entry(playlist_id: int, entry_id: int, user: CurrentUser, session: DbSession) -> s.Playlist:
    pl = _own(session, user.id, playlist_id)
    entries = _entries(session, playlist_id)
    target = next((e for e in entries if e.id == entry_id), None)
    if target is None:
        raise not_found("playlist entry")
    session.delete(target)
    _renumber(session, [e for e in entries if e.id != entry_id])
    pl.updated_at = utcnow()
    session.add(pl)
    session.commit()
    session.refresh(pl)
    return playlist_full(session, pl)


@router.put("/{playlist_id}/order", response_model=s.Playlist)
def reorder(playlist_id: int, body: OrderBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    pl = _own(session, user.id, playlist_id)
    entries = _entries(session, playlist_id)
    by_id = {e.id: e for e in entries}
    if sorted(body.entry_ids) != sorted(by_id):
        raise ApiError(400, "entryIds must list every entry of the playlist exactly once")
    _renumber(session, [by_id[i] for i in body.entry_ids])
    pl.updated_at = utcnow()
    session.add(pl)
    session.commit()
    session.refresh(pl)
    return playlist_full(session, pl)


def _remove_cover_file(pl: Playlist) -> None:
    if pl.cover_file:
        (settings.covers_dir / pl.cover_file).unlink(missing_ok=True)
        pl.cover_file = None


def _image_ext(head: bytes) -> str | None:
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


@router.post("/{playlist_id}/cover", response_model=s.Playlist)
async def upload_cover(
    playlist_id: int, user: CurrentUser, session: DbSession, file: UploadFile = File(...)
) -> s.Playlist:
    user_id = user.id
    await run_db(_own, session, user_id, playlist_id)  # 404 before reading the upload
    data = await file.read(MAX_COVER + 1)
    if len(data) > MAX_COVER:
        raise ApiError(413, "cover must be 5 MB or smaller")
    ext = _image_ext(data[:12])
    if ext is None:
        raise ApiError(415, "cover must be a jpg, png or webp image")

    def write() -> s.Playlist:
        pl = _own(session, user_id, playlist_id)
        settings.covers_dir.mkdir(parents=True, exist_ok=True)
        name = f"{playlist_id}-{secrets.token_hex(6)}.{ext}"
        path = settings.covers_dir / name
        old = pl.cover_file
        pl.cover_file = name
        pl.updated_at = utcnow()
        session.add(pl)
        try:
            path.write_bytes(data)
            session.commit()
        except BaseException:
            session.rollback()
            path.unlink(missing_ok=True)  # the row never pointed at it
            raise
        if old:  # only once the new cover is committed
            (settings.covers_dir / old).unlink(missing_ok=True)
        session.refresh(pl)
        return playlist_full(session, pl)

    return await run_db(write)


@router.delete("/{playlist_id}/cover", response_model=s.Playlist)
def delete_cover(playlist_id: int, user: CurrentUser, session: DbSession) -> s.Playlist:
    pl = _own(session, user.id, playlist_id)
    _remove_cover_file(pl)
    pl.updated_at = utcnow()
    session.add(pl)
    session.commit()
    session.refresh(pl)
    return playlist_full(session, pl)
