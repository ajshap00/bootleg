"""Shared persistence helpers for Track payloads and playlist serialization."""
from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timezone

from sqlmodel import Session, select

from . import overrides
from . import schemas as s
from .models import Playlist, PlaylistEntry, TrackRow, utcnow


def iso(dt: datetime) -> str:
    dt = dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def upsert_track(session: Session, track: s.Track) -> None:
    row = session.get(TrackRow, track.id)
    track = overrides.keep_original(row_to_track(row) if row is not None else None, track,
                                    overrides.current(session).get(track.id), overrides.album_arts(session))
    payload = track.model_dump_json(by_alias=True)
    if row is None:
        session.add(TrackRow(id=track.id, data=payload))
    elif row.data != payload:
        # A client copy saved before `explicit` existed says false; keep the stored answer.
        if not track.explicit and s.Track.model_validate_json(row.data).explicit:
            payload = track.model_copy(update={"explicit": True}).model_dump_json(by_alias=True)
            if row.data == payload:
                return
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
