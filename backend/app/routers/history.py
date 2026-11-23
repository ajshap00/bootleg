"""Play history, resume positions and listening stats (per user)."""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlmodel import select

from .. import schemas as s
from ..attribution import attribute_one, resolve_name
from ..auth import CurrentUser, DbSession, current_user
from ..db import run_db
from ..models import HistoryRow, ResumeRow, utcnow
from ..titles import primary_artist
from ..tracks_repo import iso, load_tracks, upsert_track
from ..unofficial_match import norm

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class HistoryBody(s.Camel):
    track: s.Track
    position: float | None = None


class ResumeBody(s.Camel):
    position: float


@router.post("/history")
async def add_history(body: HistoryBody, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    track = await attribute_one(body.track)  # before any write: the cache uses its own connection

    def write() -> None:
        upsert_track(session, track)
        session.flush()
        session.add(HistoryRow(user_id=user.id, track_id=track.id, position=body.position))  # type: ignore[arg-type]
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
    played = [tracks[r.track_id] for r in rows if r.track_id in tracks]
    plays: Counter[str] = Counter(t.id for t in played)
    return s.Stats(
        days=days,
        total_plays=len(played),
        total_seconds=sum(t.duration for t in played),
        top_artists=top_artists(played),
        top_tracks=[s.TopTrackStat(track=tracks[tid], plays=n) for tid, n in plays.most_common(10)],
    )


def top_artists(played: list[s.Track], limit: int = 10) -> list[s.TopArtistStat]:
    """Group plays by artistId, else by normalized primary artist ("Lil Wayne ft. Drake" -> Lil Wayne).

    Plays sharing a primary name share that name's most common artistId. A name no play carries an
    id for is resolved through the attribution cache (name -> YT Music artist), so plays recorded
    before a lookup finished (YouTube, SoundCloud) merge with the YT Music artist's plays. The
    label is the canonical name when known; artwork prefers a YT Music song's.
    """
    ids_by_name: defaultdict[str, Counter[str]] = defaultdict(Counter)
    for t in played:
        if t.artist_id:
            ids_by_name[norm(primary_artist(t.artist))][t.artist_id] += 1
    resolved: dict[str, tuple[str, str] | None] = {}
    canonical: dict[str, str] = {}
    plays: Counter[str] = Counter()
    labels: defaultdict[str, Counter[str]] = defaultdict(Counter)
    art: dict[str, str | None] = {}
    official_art: dict[str, str] = {}
    artist_ids: dict[str, str] = {}
    for t in played:
        name = primary_artist(t.artist)
        known = ids_by_name.get(norm(name))
        artist_id = known.most_common(1)[0][0] if known else None
        if artist_id is None and norm(name):
            if norm(name) not in resolved:
                resolved[norm(name)] = resolve_name(name)
            match = resolved[norm(name)]
            if match:
                artist_id = match[1]
                canonical[f"id:{artist_id}"] = match[0]
        key = f"id:{artist_id}" if artist_id else f"name:{norm(name) or name}"
        if artist_id:
            artist_ids[key] = artist_id
        plays[key] += 1
        labels[key][name] += 1
        art.setdefault(key, t.artwork_url)
        if t.source == "ytmusic" and t.artwork_url:
            official_art.setdefault(key, t.artwork_url)
    return [
        s.TopArtistStat(
            artist=canonical.get(k) or labels[k].most_common(1)[0][0], artist_id=artist_ids.get(k), plays=n,
            artwork_url=official_art.get(k) or art.get(k),
        )
        for k, n in plays.most_common(limit)
    ]
