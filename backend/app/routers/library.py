"""Likes and saved albums / artists (per user)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlmodel import select

from .. import overrides
from .. import schemas as s
from ..attribution import attribute_one
from ..auth import CurrentUser, DbSession, current_user
from ..db import run_db
from ..models import Like, SavedAlbum, SavedArtist, utcnow
from ..tracks_repo import load_tracks, upsert_track

router = APIRouter(prefix="/api/library", dependencies=[Depends(current_user)])


@router.get("/likes", response_model=list[s.Track])
def get_likes(user: CurrentUser, session: DbSession) -> list[s.Track]:
    likes = session.exec(select(Like).where(Like.user_id == user.id).order_by(Like.created_at.desc())).all()  # type: ignore[attr-defined]
    tracks = load_tracks(session, (l.track_id for l in likes))
    return [tracks[l.track_id] for l in likes if l.track_id in tracks]


@router.put("/likes")
async def put_like(track: s.Track, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    user_id = user.id
    track = await attribute_one(track)  # before any write: the cache uses its own connection

    def write() -> None:
        upsert_track(session, track)
        session.flush()
        # INSERT OR IGNORE: a double tap (two requests at once) must not hit the primary key.
        session.exec(sqlite_insert(Like).values(  # type: ignore[call-overload]
            user_id=user_id, track_id=track.id, created_at=utcnow()).on_conflict_do_nothing())
        session.commit()

    await run_db(write)
    return {"ok": True}


@router.delete("/likes/{track_id:path}")
def delete_like(track_id: str, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    row = session.get(Like, (user.id, track_id))
    if row:
        session.delete(row)
        session.commit()
    return {"ok": True}


@router.get("/like-ids", response_model=list[str])
def like_ids(user: CurrentUser, session: DbSession) -> list[str]:
    rows = session.exec(select(Like.track_id).where(Like.user_id == user.id).order_by(Like.created_at.desc())).all()  # type: ignore[attr-defined]
    return list(rows)


@router.get("/albums", response_model=list[s.AlbumSummary])
def get_albums(user: CurrentUser, session: DbSession) -> list[s.AlbumSummary]:
    rows = session.exec(
        select(SavedAlbum).where(SavedAlbum.user_id == user.id).order_by(SavedAlbum.created_at.desc())  # type: ignore[attr-defined]
    ).all()
    albums = [s.AlbumSummary.model_validate_json(r.data) for r in rows]
    return overrides.apply(albums, overrides.current(session), overrides.album_arts(session))


@router.put("/albums")
def put_album(album: s.AlbumSummary, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    payload = album.model_dump_json(by_alias=True)
    # Upsert: a double tap (two requests at once) must not hit the primary key.
    stmt = sqlite_insert(SavedAlbum).values(user_id=user.id, browse_id=album.browse_id, data=payload, created_at=utcnow())
    session.exec(stmt.on_conflict_do_update(index_elements=["user_id", "browse_id"], set_={"data": payload}))  # type: ignore[call-overload]
    session.commit()
    return {"ok": True}


@router.delete("/albums/{browse_id}")
def delete_album(browse_id: str, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    row = session.get(SavedAlbum, (user.id, browse_id))
    if row:
        session.delete(row)
        session.commit()
    return {"ok": True}


@router.get("/artists", response_model=list[s.ArtistSummary])
def get_artists(user: CurrentUser, session: DbSession) -> list[s.ArtistSummary]:
    rows = session.exec(
        select(SavedArtist).where(SavedArtist.user_id == user.id).order_by(SavedArtist.created_at.desc())  # type: ignore[attr-defined]
    ).all()
    return [s.ArtistSummary.model_validate_json(r.data) for r in rows]


@router.put("/artists")
def put_artist(artist: s.ArtistSummary, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    payload = artist.model_dump_json(by_alias=True)
    # Upsert: a double tap (two requests at once) must not hit the primary key.
    stmt = sqlite_insert(SavedArtist).values(user_id=user.id, browse_id=artist.browse_id, data=payload, created_at=utcnow())
    session.exec(stmt.on_conflict_do_update(index_elements=["user_id", "browse_id"], set_={"data": payload}))  # type: ignore[call-overload]
    session.commit()
    return {"ok": True}


@router.delete("/artists/{browse_id}")
def delete_artist(browse_id: str, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    row = session.get(SavedArtist, (user.id, browse_id))
    if row:
        session.delete(row)
        session.commit()
    return {"ok": True}
