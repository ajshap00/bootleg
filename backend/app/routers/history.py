"""Play history, resume positions and listening stats (per user)."""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlmodel import col, func, select

from .. import schemas as s
from ..attribution import attribute_one, resolve_names
from ..auth import CurrentUser, DbSession, current_user
from ..db import run_db
from ..models import HistoryRow, ResumeRow, TrackRow, utcnow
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


@dataclass(frozen=True)
class _Played:
    """The Track fields stats need, read from stored JSON without full validation."""

    artist: str
    artist_id: str | None
    source: str
    artwork_url: str | None


@router.get("/stats", response_model=s.Stats)
def stats(user: CurrentUser, session: DbSession, days: int = Query(30, ge=0, le=3650)) -> s.Stats:
    """`days=0` is all time. Aggregated in SQL per track, so 200k imported plays stay fast."""
    q = (
        select(
            HistoryRow.track_id, TrackRow.data, func.count(), func.count(col(HistoryRow.seconds)),
            func.coalesce(func.sum(HistoryRow.seconds), 0.0),
        )
        .join(TrackRow, col(TrackRow.id) == col(HistoryRow.track_id))
        .where(HistoryRow.user_id == user.id)
        .group_by(HistoryRow.track_id)
        .order_by(func.min(HistoryRow.id))  # first-played order breaks ties, like before
    )
    if days:
        q = q.where(HistoryRow.played_at >= utcnow() - timedelta(days=days))
    rows = session.exec(q).all()
    played: list[_Played] = []
    weights: list[int] = []
    total_seconds = 0.0
    total_plays = 0
    for _tid, data, n, timed, seconds in rows:
        d = json.loads(data)
        played.append(_Played(d.get("artist") or "", d.get("artistId"), d.get("source") or "", d.get("artworkUrl")))
        weights.append(n)
        total_plays += n
        total_seconds += seconds + (n - timed) * (d.get("duration") or 0)
    top = sorted(range(len(rows)), key=lambda i: -weights[i])[:10]  # stable: ties keep first-played order
    return s.Stats(
        days=days,
        total_plays=total_plays,
        total_seconds=total_seconds,
        top_artists=top_artists(played, weights=weights),
        top_tracks=[s.TopTrackStat(track=s.Track.model_validate_json(rows[i][1]), plays=weights[i]) for i in top],
    )


def top_artists(
    played: Sequence[s.Track | _Played], limit: int = 10, weights: Sequence[int] | None = None
) -> list[s.TopArtistStat]:
    """Group plays by artistId, else by normalized primary artist ("Lil Wayne ft. Drake" -> Lil Wayne).

    Plays sharing a primary name share that name's most common artistId. A name no play carries an
    id for is resolved through the attribution cache (name -> YT Music artist), so plays recorded
    before a lookup finished (YouTube, SoundCloud, Spotify imports) merge with the YT Music artist's
    plays. The label is the canonical name when known; artwork prefers a YT Music song's.
    `weights[i]` is the play count of `played[i]` (1 each when omitted).
    """
    ws = weights if weights is not None else [1] * len(played)
    ids_by_name: defaultdict[str, Counter[str]] = defaultdict(Counter)
    for t, w in zip(played, ws):
        if t.artist_id:
            ids_by_name[norm(primary_artist(t.artist))][t.artist_id] += w
    unknown = {primary_artist(t.artist) for t in played if norm(primary_artist(t.artist)) not in ids_by_name}
    resolved = resolve_names([n for n in unknown if norm(n)]) if unknown else {}
    canonical: dict[str, str] = {}
    plays: Counter[str] = Counter()
    labels: defaultdict[str, Counter[str]] = defaultdict(Counter)
    art: dict[str, str | None] = {}
    official_art: dict[str, str] = {}
    artist_ids: dict[str, str] = {}
    for t, w in zip(played, ws):
        name = primary_artist(t.artist)
        known = ids_by_name.get(norm(name))
        artist_id = known.most_common(1)[0][0] if known else None
        if artist_id is None and norm(name):
            match = resolved.get(norm(name))
            if match:
                artist_id = match[1]
                canonical[f"id:{artist_id}"] = match[0]
        key = f"id:{artist_id}" if artist_id else f"name:{norm(name) or name}"
        if artist_id:
            artist_ids[key] = artist_id
        plays[key] += w
        labels[key][name] += w
        if t.artwork_url:  # imported Spotify tracks have none: never let them hide another's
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
