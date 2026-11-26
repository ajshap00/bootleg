"""Share a track or playlist with another user."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import Field
from sqlalchemy import update
from sqlmodel import Session, select

from .. import schemas as s
from ..auth import CurrentUser, DbSession, current_user, to_user
from ..errors import ApiError, not_found
from ..models import Playlist, PlaylistEntry, ShareRow, User
from ..tracks_repo import iso, load_tracks, playlist_full, playlist_summary, upsert_track
from .playlists import insert_tracks

router = APIRouter(prefix="/api/shares", dependencies=[Depends(current_user)])


class ShareBody(s.Camel):
    to_user_id: int
    kind: Literal["track", "playlist"]
    track: s.Track | None = None
    playlist_id: int | None = None
    message: str | None = Field(default=None, max_length=1000)


def _out(session: Session, row: ShareRow, *, with_recipient: bool = False) -> s.Share:
    sender = session.get(User, row.from_user_id)
    recipient = session.get(User, row.to_user_id) if with_recipient else None
    track = None
    if row.track_id:
        track = load_tracks(session, [row.track_id]).get(row.track_id)
    playlist = None
    if row.playlist_id:
        pl = session.get(Playlist, row.playlist_id)
        playlist = playlist_summary(session, pl) if pl else None
    return s.Share(
        id=row.id,  # type: ignore[arg-type]
        from_=to_user(sender),  # type: ignore[arg-type]
        kind=row.kind,  # type: ignore[arg-type]
        track=track,
        playlist=playlist,
        message=row.message,
        created_at=iso(row.created_at),
        seen=row.seen,
        to=to_user(recipient) if recipient else None,
    )


def _inbox_row(session: Session, user: User, share_id: int) -> ShareRow:
    row = session.get(ShareRow, share_id)
    if row is None or row.to_user_id != user.id:
        raise not_found("share")
    return row


@router.post("", response_model=s.Share, response_model_by_alias=True)
def create_share(body: ShareBody, user: CurrentUser, session: DbSession) -> s.Share:
    if body.to_user_id == user.id:
        raise ApiError(400, "you cannot share with yourself")
    if session.get(User, body.to_user_id) is None:
        raise not_found("user")
    row = ShareRow(from_user_id=user.id, to_user_id=body.to_user_id, kind=body.kind, message=body.message)  # type: ignore[arg-type]
    if body.kind == "track":
        if body.track is None:
            raise ApiError(400, "track is required when kind is 'track'")
        upsert_track(session, body.track)
        session.flush()
        row.track_id = body.track.id
    else:
        pl = session.get(Playlist, body.playlist_id) if body.playlist_id else None
        if pl is None or pl.user_id != user.id:
            raise ApiError(400, "playlistId must be one of your playlists")
        row.playlist_id = pl.id
    session.add(row)
    session.commit()
    session.refresh(row)
    return _out(session, row)


@router.get("", response_model=list[s.Share], response_model_by_alias=True)
def inbox(user: CurrentUser, session: DbSession) -> list[s.Share]:
    rows = session.exec(
        select(ShareRow).where(ShareRow.to_user_id == user.id).order_by(ShareRow.created_at.desc(), ShareRow.id.desc())  # type: ignore[attr-defined]
    ).all()
    return [_out(session, r) for r in rows]


@router.get("/sent", response_model=list[s.Share], response_model_by_alias=True)
def sent(user: CurrentUser, session: DbSession) -> list[s.Share]:
    """Shares this user sent, newest first, with the recipient and whether they have seen it."""
    rows = session.exec(
        select(ShareRow).where(ShareRow.from_user_id == user.id).order_by(ShareRow.created_at.desc(), ShareRow.id.desc())  # type: ignore[attr-defined]
    ).all()
    return [_out(session, r, with_recipient=True) for r in rows]


@router.post("/{share_id}/seen")
def mark_seen(share_id: int, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    row = _inbox_row(session, user, share_id)
    row.seen = True
    session.add(row)
    session.commit()
    return {"ok": True}


def _accepted_copy(session: Session, row: ShareRow, user: User) -> Playlist | None:
    """The copy an earlier accept made, if the recipient still has it."""
    pl = session.get(Playlist, row.accepted_playlist_id) if row.accepted_playlist_id else None
    return pl if pl is not None and pl.user_id == user.id else None


@router.post("/{share_id}/accept", response_model=s.Playlist)
def accept(share_id: int, user: CurrentUser, session: DbSession) -> s.Playlist:
    row = _inbox_row(session, user, share_id)
    source = session.get(Playlist, row.playlist_id) if row.playlist_id else None
    if row.kind != "playlist" or source is None:
        raise ApiError(400, "this share has no playlist to accept")
    accepted = _accepted_copy(session, row, user)
    if accepted is not None:
        return playlist_full(session, accepted)
    entries = session.exec(
        select(PlaylistEntry).where(PlaylistEntry.playlist_id == source.id).order_by(PlaylistEntry.position)  # type: ignore[arg-type]
    ).all()
    tracks = load_tracks(session, (e.track_id for e in entries))
    copy = Playlist(user_id=user.id, name=source.name)  # type: ignore[arg-type]
    session.add(copy)
    session.flush()
    insert_tracks(session, copy, [tracks[e.track_id] for e in entries if e.track_id in tracks], None)
    # Claim the share for this copy unless a concurrent accept already did.
    claimed = session.exec(
        update(ShareRow)  # type: ignore[call-overload]
        .where(ShareRow.id == row.id, ShareRow.accepted_playlist_id == row.accepted_playlist_id)  # type: ignore[arg-type]
        .values(accepted_playlist_id=copy.id, seen=True)
    ).rowcount
    if not claimed:
        session.rollback()
        session.refresh(row)
        accepted = _accepted_copy(session, row, user)
        if accepted is None:
            raise ApiError(409, "accept conflicted with another request; try again")
        return playlist_full(session, accepted)
    session.commit()
    session.refresh(copy)
    return playlist_full(session, copy)
