"""Play history, resume positions and listening stats (per user)."""
from __future__ import annotations

from collections import Counter
from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlmodel import select

from .. import schemas as s
from ..auth import CurrentUser, DbSession, current_user
from ..models import HistoryRow, ResumeRow, utcnow
from ..tracks_repo import iso, load_tracks, upsert_track

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class HistoryBody(s.Camel):
    track: s.Track
    position: float | None = None


class ResumeBody(s.Camel):
    position: float


@router.post("/history")
def add_history(body: HistoryBody, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    upsert_track(session, body.track)
    session.flush()
    session.add(HistoryRow(user_id=user.id, track_id=body.track.id, position=body.position))  # type: ignore[arg-type]
    session.commit()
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
        s.HistoryEntry(id=r.id, played_at=iso(r.played_at), position=r.position, track=tracks[r.track_id])  # type: ignore[arg-type]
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


@router.get("/stats", response_model=s.Stats)
def stats(user: CurrentUser, session: DbSession, days: int = Query(30, ge=1, le=3650)) -> s.Stats:
    since = utcnow() - timedelta(days=days)
    rows = session.exec(
        select(HistoryRow).where(HistoryRow.user_id == user.id, HistoryRow.played_at >= since)
    ).all()
    tracks = load_tracks(session, (r.track_id for r in rows))
    plays: Counter[str] = Counter()
    artist_plays: Counter[str] = Counter()
    artist_art: dict[str, str | None] = {}
    seconds = 0.0
    for r in rows:
        t = tracks.get(r.track_id)
        if t is None:
            continue
        plays[t.id] += 1
        artist_plays[t.artist] += 1
        artist_art.setdefault(t.artist, t.artwork_url)
        seconds += t.duration
    return s.Stats(
        days=days,
        total_plays=sum(plays.values()),
        total_seconds=seconds,
        top_artists=[
            s.TopArtistStat(artist=a, plays=n, artwork_url=artist_art.get(a))
            for a, n in artist_plays.most_common(10)
        ],
        top_tracks=[s.TopTrackStat(track=tracks[tid], plays=n) for tid, n in plays.most_common(10)],
    )
