"""Shared persistence helpers for Track payloads and playlist serialization."""
from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timezone

from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlmodel import Session, select

from . import overrides
from . import schemas as s
from .models import Playlist, PlaylistEntry, TrackRow, utcnow


def iso(dt: datetime) -> str:
    dt = dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def upsert_track(session: Session, track: s.Track) -> None:
    """Store a client's copy of `track`. Race-free: two requests saving one new track at once
    both succeed (INSERT .. ON CONFLICT DO NOTHING, then the update path for the loser).

    For a track already stored, the audio identity (`videoId`, `source`) never changes: every
    user plays from this row, so a client copy must not swap the audio. Only server code
    (resolvers, overrides) decides what plays."""
    row = session.get(TrackRow, track.id)
    if row is None:
        track = overrides.keep_original(None, track, None, overrides.album_arts(session))
        payload = track.model_dump_json(by_alias=True)
        inserted = session.exec(sqlite_insert(TrackRow).values(  # type: ignore[call-overload]
            id=track.id, data=payload, updated_at=utcnow()).on_conflict_do_nothing(index_elements=["id"]))
        if inserted.rowcount:
            return
        row = session.get(TrackRow, track.id, populate_existing=True)
        if row is None:  # deleted in between: nothing left to merge into
            return
    stored = row_to_track(row)
    track = overrides.keep_original(stored, track, overrides.current(session).get(track.id), overrides.album_arts(session))
    keep: dict[str, object] = {"video_id": stored.video_id, "source": stored.source}
    # A client copy saved before `explicit` existed says false; keep the stored answer.
    if not track.explicit and stored.explicit:
        keep["explicit"] = True
    payload = track.model_copy(update=keep).model_dump_json(by_alias=True)
    if row.data != payload:
        row.data = payload
        row.updated_at = utcnow()
        session.add(row)


def row_to_track(row: TrackRow) -> s.Track:
    return s.Track.model_validate_json(row.data)


def load_tracks(session: Session, ids: Iterable[str], raw: bool = False) -> dict[str, s.Track]:
    """Stored Tracks by id, with track overrides applied unless `raw`."""
    ids = list(set(ids))
    if not ids:
        return {}
    rows = session.exec(select(TrackRow).where(TrackRow.id.in_(ids))).all()  # type: ignore[attr-defined]
    if raw:
        return {r.id: row_to_track(r) for r in rows}
    ovs, arts = overrides.current(session), overrides.album_arts(session)
    return {r.id: overrides.apply_track(row_to_track(r), ovs, arts) for r in rows}


def playlist_summary(session: Session, pl: Playlist) -> s.PlaylistSummary:
    entries = session.exec(
        select(PlaylistEntry).where(PlaylistEntry.playlist_id == pl.id).order_by(PlaylistEntry.position)
    ).all()
    tracks = load_tracks(session, (e.track_id for e in entries))
    mosaic: list[str] = []
    for e in entries:
        art = tracks[e.track_id].artwork_url if e.track_id in tracks else None
        if art and art not in mosaic:
            mosaic.append(art)
        if len(mosaic) == 4:
            break
    return s.PlaylistSummary(
        id=pl.id,  # type: ignore[arg-type]
        name=pl.name,
        track_count=len(entries),
        cover_url=f"/api/img/cover/{pl.cover_file}" if pl.cover_file else None,
        mosaic=mosaic,
        updated_at=iso(pl.updated_at),
    )


def playlist_full(session: Session, pl: Playlist) -> s.Playlist:
    entries = session.exec(
        select(PlaylistEntry).where(PlaylistEntry.playlist_id == pl.id).order_by(PlaylistEntry.position, PlaylistEntry.id)
    ).all()
    tracks = load_tracks(session, (e.track_id for e in entries))
    out = [
        s.PlaylistEntry(entry_id=e.id, position=e.position, added_at=iso(e.added_at), track=tracks[e.track_id])  # type: ignore[arg-type]
        for e in entries if e.track_id in tracks
    ]
    summary = playlist_summary(session, pl)
    return s.Playlist(**summary.model_dump(), entries=out, duration=sum(e.track.duration for e in out))
