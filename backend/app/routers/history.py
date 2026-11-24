"""Play history and resume positions (per user). Listening stats live in `stats.py`."""
from __future__ import annotations


from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlmodel import select

from .. import schemas as s
from ..attribution import attribute_one
from ..auth import CurrentUser, DbSession, current_user
from ..db import run_db
from ..models import HistoryRow, ResumeRow, utcnow
from ..tracks_repo import iso, load_tracks, upsert_track

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class HistoryBody(s.Camel):
    track: s.Track
    position: float | None = Field(None, ge=0)
    context_route: str | None = Field(None, max_length=200)
    context_label: str | None = Field(None, max_length=200)


class ResumeBody(s.Camel):
    position: float = Field(ge=0)


@router.post("/history")
async def add_history(body: HistoryBody, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    track = await attribute_one(body.track)  # before any write: the cache uses its own connection

    def write() -> None:
        upsert_track(session, track)
        session.flush()
        session.add(HistoryRow(user_id=user.id, track_id=track.id, position=body.position,
                                context_route=body.context_route, context_label=body.context_label))  # type: ignore[arg-type]
        session.commit()

    await run_db(write)
    return {"ok": True}


@router.get("/history", response_model=list[s.HistoryEntry])
def get_history(
    user: CurrentUser, session: DbSession, limit: int = Query(100, ge=1, le=1000)
) -> list[s.HistoryEntry]:
    rows = session.exec(
        select(HistoryRow).where(HistoryRow.user_id == user.id)
        .order_by(HistoryRow.played_at.desc(), HistoryRow.id.desc())  # type: ignore[attr-defined]
        .limit(limit)
    ).all()
    tracks = load_tracks(session, (r.track_id for r in rows))
    return [
        s.HistoryEntry(id=r.id, played_at=iso(r.played_at), position=r.position, track=tracks[r.track_id],
                       context_route=r.context_route, context_label=r.context_label)  # type: ignore[arg-type]
        for r in rows if r.track_id in tracks
    ]


@router.get("/resume/{track_id:path}")
def get_resume(track_id: str, user: CurrentUser, session: DbSession) -> dict[str, float | None]:
    row = session.get(ResumeRow, (user.id, track_id))
    return {"position": row.position if row else None}


@router.put("/resume/{track_id:path}")
def put_resume(track_id: str, body: ResumeBody, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    row = session.get(ResumeRow, (user.id, track_id))
    if body.position <= 0:
        if row:
            session.delete(row)
    elif row:
        row.position, row.updated_at = body.position, utcnow()
        session.add(row)
    else:
        session.add(ResumeRow(user_id=user.id, track_id=track_id, position=body.position))  # type: ignore[arg-type]
    session.commit()
    return {"ok": True}
