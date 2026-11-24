"""Play history and resume positions (per user). Listening stats live in `stats.py`."""
from __future__ import annotations


from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlalchemy import case, func
from sqlalchemy.dialects.sqlite import insert
from sqlmodel import select

from .. import schemas as s
from ..attribution import attribute_one
from ..auth import CurrentUser, DbSession, current_user
from ..db import run_db
from ..listens import EndReason, is_stream, stream_cond
from ..models import HistoryRow, ResumeRow, utcnow
from ..tracks_repo import iso, load_tracks, upsert_track

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class HistoryBody(s.Camel):
    track: s.Track
    position: float | None = Field(None, ge=0)
    context_route: str | None = Field(None, max_length=200)
    context_label: str | None = Field(None, max_length=200)
    # One listen, posted when it becomes a stream and again when it ends (same play_id: one row).
    # Bodies without play_id (older clients) are plays posted once, after 30 s: always streams.
    play_id: str | None = Field(None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    seconds: float | None = Field(None, ge=0, le=86_400)  # listened, excluding pauses and seeks
    duration: float | None = Field(None, ge=0, le=86_400)  # the part played (a segment's length)
    end_reason: EndReason | None = None
    # Listening began past the stream threshold (the start was heard on another device): it also
    # counts as a stream once it plays to the end.
    resumed: bool = False


_FINAL = ("finished", "skipped")


class ResumeBody(s.Camel):
    position: float = Field(ge=0)


@router.post("/history")
async def add_history(body: HistoryBody, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    track = await attribute_one(body.track)  # before any write: the cache uses its own connection

    def write() -> None:
        upsert_track(session, track)
        session.flush()
        if body.play_id is None:
            session.add(HistoryRow(user_id=user.id, track_id=track.id, position=body.position,
                                   context_route=body.context_route, context_label=body.context_label))  # type: ignore[arg-type]
            session.commit()
            return
        seconds = body.seconds or 0.0
        duration = body.duration if body.duration is not None else track.duration
        row = {
            "user_id": user.id, "track_id": track.id, "played_at": utcnow(), "position": body.position,
            "context_route": body.context_route, "context_label": body.context_label, "play_id": body.play_id,
            "seconds": seconds, "end_reason": body.end_reason,
            "stream": is_stream(seconds, duration) or (body.resumed and body.end_reason == "finished"),
        }
        stmt = insert(HistoryRow).values(**row)
        new, old = stmt.excluded, HistoryRow.__table__.c  # type: ignore[attr-defined]
        # Updates may arrive in any order (outbox replays, a checkpoint racing the end): every field
        # only moves forward. A final reason (finished / skipped) is never replaced by "stopped" or NULL.
        stmt = stmt.on_conflict_do_update(
            index_elements=[old.user_id, old.play_id], index_where=old.play_id.isnot(None),
            set_={
                "seconds": func.max(func.coalesce(old.seconds, 0.0), new.seconds),
                "stream": func.max(func.coalesce(old.stream, False), new.stream),
                "position": func.coalesce(new.position, old.position),
                "end_reason": case(
                    (new.end_reason.in_(_FINAL), new.end_reason),
                    (old.end_reason.in_(_FINAL), old.end_reason),
                    else_=func.coalesce(new.end_reason, old.end_reason),
                ),
            },
            where=old.track_id == new.track_id,  # a play id reused for another track changes nothing
        )
        session.execute(stmt)
        session.commit()

    await run_db(write)
    return {"ok": True}


@router.get("/history", response_model=list[s.HistoryEntry])
def get_history(
    user: CurrentUser, session: DbSession, limit: int = Query(100, ge=1, le=1000)
) -> list[s.HistoryEntry]:
    rows = session.exec(
        # Streams only: a play skipped before it counted is not "recently played".
        select(HistoryRow).where(HistoryRow.user_id == user.id, stream_cond())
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
