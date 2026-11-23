"""Track overrides: corrected song details (title, artist and artist links, album, explicit).

Global on this private server: every user sees an override and any logged-in user may edit it.
Applying them is `overrides.py`; this router only reads and writes the table.
"""
from __future__ import annotations

import json
import re

from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from .. import overrides
from .. import schemas as s
from .. import spotify_catalog as spc
from .. import spotify_search as ss
from ..auth import CurrentUser, DbSession, current_user
from ..db import get_engine, run_db
from ..errors import ApiError
from ..models import SavedArtist, TrackOverride, TrackRow, User, utcnow
from ..tracks_repo import iso, row_to_track, upsert_track

router = APIRouter(prefix="/api/track-overrides", dependencies=[Depends(current_user)])

_CHANNEL_ID = re.compile(r"UC[A-Za-z0-9_-]{20,30}")
_TEXT = ("title", "artist", "album", "album_id")


def _out(session: Session, track_id: str) -> s.TrackOverride:
    row = session.get(TrackOverride, track_id)
    stored = session.get(TrackRow, track_id)
    original = row_to_track(stored) if stored else None
    track = overrides.apply_track(original, overrides.current(session)) if original else None
    if row is None:
        return s.TrackOverride(track_id=track_id, edited=False, original=original, track=track)
    user = session.get(User, row.updated_by) if row.updated_by is not None else None
    return s.TrackOverride(
        track_id=track_id, edited=True, title=row.title, artist=row.artist,
        artist_ids=json.loads(row.artist_ids) if row.artist_ids is not None else None,
        album=row.album, album_id=row.album_id, explicit=row.explicit,
        updated_by=user.username if user else None, updated_at=iso(row.updated_at), original=original, track=track,
    )


@router.get("/{track_id:path}", response_model=s.TrackOverride)
def get_override(track_id: str, session: DbSession) -> s.TrackOverride:
    return _out(session, track_id)


async def _artist_ids(ids: list[str]) -> list[str]:
    """YT channel ids (`UC…`) as given; `spotify:<id>` (Spotify-first search) -> the YT artist id;
    anything else must be an artist some user saved. Order kept, duplicates dropped."""
    out: list[str] = []
    other: list[str] = []
    for raw in ids:
        bid = raw.strip()
        if bid.startswith(spc.PREFIX) and spc.parse_id(bid):
            yt_id = await ss.youtube_artist_id(bid)
            if not yt_id:
                raise ApiError(422, f"no YouTube Music artist for {bid}")
            bid = yt_id
        elif not _CHANNEL_ID.fullmatch(bid):
            other.append(bid)
        if bid not in out:
            out.append(bid)
    if other:
        def saved() -> set[str]:
            with Session(get_engine()) as session:
                return set(session.exec(select(SavedArtist.browse_id).where(SavedArtist.browse_id.in_(other))).all())  # type: ignore[attr-defined]
        missing = set(other) - await run_db(saved)
        if missing:
            raise ApiError(422, f"not an artist id: {', '.join(sorted(missing))}")
    return out


@router.put("/{track_id:path}", response_model=s.TrackOverride)
async def put_override(track_id: str, body: s.TrackOverrideBody, user: CurrentUser) -> s.TrackOverride:
    sent = body.model_fields_set
    if body.track is not None and body.track.id != track_id:
        raise ApiError(422, "track.id does not match the path")
    artist_ids = await _artist_ids(body.artist_ids) if "artist_ids" in sent and body.artist_ids is not None else None

    def write() -> s.TrackOverride:
        with Session(get_engine()) as session:
            if session.get(TrackRow, track_id) is None:
                if body.track is None:
                    raise ApiError(404, "unknown track: send it as `track`")
                upsert_track(session, body.track)  # the original, kept for a reset
            row = session.get(TrackOverride, track_id) or TrackOverride(track_id=track_id)
            for name in _TEXT:
                if name in sent:
                    value = (getattr(body, name) or "").strip()
                    setattr(row, name, value or None)
            if "artist_ids" in sent:
                row.artist_ids = json.dumps(artist_ids) if artist_ids is not None else None
            if "explicit" in sent:
                row.explicit = body.explicit
            if row.artist_ids not in (None, "[]") and row.artist is None:
                raise ApiError(422, "artist is required when linking artists")
            if all(getattr(row, f) is None for f in (*_TEXT, "artist_ids", "explicit")):
                if session.get(TrackOverride, track_id) is not None:
                    session.delete(row)
            else:
                row.updated_by, row.updated_at = user.id, utcnow()
                session.add(row)
            session.commit()
            overrides.reload(session)
            return _out(session, track_id)

    return await run_db(write)


@router.delete("/{track_id:path}", response_model=s.TrackOverride)
def delete_override(track_id: str, session: DbSession) -> s.TrackOverride:
    row = session.get(TrackOverride, track_id)
    if row is not None:
        session.delete(row)
        session.commit()
        overrides.reload(session)
    return _out(session, track_id)
