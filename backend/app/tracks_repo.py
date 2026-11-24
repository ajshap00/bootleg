"""Shared persistence helpers for Track payloads and playlist serialization."""
from __future__ import annotations

import json
import logging
from collections.abc import Iterable
from datetime import datetime, timezone

from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlmodel import Session, select

from . import overrides
from . import schemas as s
from .models import Playlist, PlaylistEntry, TrackRow, utcnow

log = logging.getLogger(__name__)


# Ids with no audio of their own; the server resolves a playable match on play.
RESOLVE_PREFIXES = ("spotify:", "itunes:")


def iso(dt: datetime) -> str:
    dt = dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def upsert_track(session: Session, track: s.Track) -> None:
    """Store a client's copy of `track`. Race-free: two requests saving one new track at once
    both succeed (INSERT .. ON CONFLICT DO NOTHING, then the update path for the loser).

    For a track already stored, the audio (`videoId`) never changes: every user plays from this
    row, so a client copy must not swap the audio. `source` only upgrades youtube -> ytmusic. Only server code
    (resolvers, overrides) decides what plays.

    A resolve-on-play id (`spotify:`, `itunes:`) is stored as itself: a client playing its match
    sends the match's audio, but which upload plays is decided again by the resolver on each play."""
    if track.id.startswith(RESOLVE_PREFIXES) and track.video_id != track.id:
        source = "spotify" if track.id.startswith("spotify:") else "itunes"
        track = track.model_copy(update={"video_id": track.id, "source": source})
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
    stored = parse_track(row.data)
    if stored is None:  # unreadable row: the client copy replaces it
        row.data, row.updated_at = track.model_dump_json(by_alias=True), utcnow()
        session.add(row)
        return
    track = overrides.keep_original(stored, track, overrides.current(session).get(track.id), overrides.album_arts(session))
    keep: dict[str, object] = {"video_id": stored.video_id}
    # Same audio, better metadata: a YouTube copy may become the YouTube Music one, never back.
    if not (stored.source == "youtube" and track.source == "ytmusic"):
        keep["source"] = stored.source
    # A client copy saved before `explicit` existed says false; keep the stored answer.
    if not track.explicit and stored.explicit:
        keep["explicit"] = True
    # Artwork and album filled in by the server (`spotify_enrich`) survive an older client copy.
    if track.id.startswith(RESOLVE_PREFIXES):
        if not track.artwork_url and stored.artwork_url:
            keep["artwork_url"] = stored.artwork_url
        if not track.album_id and stored.album_id:
            keep["album_id"] = stored.album_id
    payload = track.model_copy(update=keep).model_dump_json(by_alias=True)
    if row.data != payload:
        row.data = payload
        row.updated_at = utcnow()
        session.add(row)


def _coerce(raw: object) -> object:
    """Repair the numbers a stored row can hold that Track rejects (a NaN saved before validation
    tightened is stored as null): duration becomes 0, a bad segment bound becomes None."""
    if not isinstance(raw, dict):
        return raw
    def ok(v: object) -> bool:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < float("inf")
    fixed = dict(raw)
    if not ok(fixed.get("duration", 0)):
        fixed["duration"] = 0
    for k in ("segmentStart", "segmentEnd", "segment_start", "segment_end"):
        if k in fixed and fixed[k] is not None and not ok(fixed[k]):
            fixed[k] = None
    return fixed


def parse_track(data: str) -> s.Track | None:
    """A stored Track payload, repaired where possible; None (logged) when it cannot be read, so
    one bad row never fails a whole playlist, history page or stats view."""
    try:
        return s.Track.model_validate_json(data)
    except ValidationError:
        pass
    try:
        return s.Track.model_validate(_coerce(json.loads(data)))
    except ValueError:  # bad JSON, or still invalid (ValidationError is a ValueError)
        log.warning("unreadable stored track: %.200s", data)
        return None


def row_to_track(row: TrackRow) -> s.Track:
    track = parse_track(row.data)
    if track is None:
        raise ValueError(f"stored track {row.id} is unreadable")
    return track


def load_tracks(session: Session, ids: Iterable[str], raw: bool = False) -> dict[str, s.Track]:
    """Stored Tracks by id, with track overrides applied unless `raw`."""
    ids = list(set(ids))
    if not ids:
        return {}
    rows = session.exec(select(TrackRow).where(TrackRow.id.in_(ids))).all()  # type: ignore[attr-defined]
    parsed = {r.id: t for r in rows if (t := parse_track(r.data)) is not None}
    if raw:
        return parsed
    ovs, arts = overrides.current(session), overrides.album_arts(session)
    return {i: overrides.apply_track(t, ovs, arts) for i, t in parsed.items()}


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


def fill_missing_artwork(session: Session, track_ids: Iterable[str], art: str) -> list[str]:
    """Set `artworkUrl` on stored resolve-on-play tracks that have none; returns the ids changed.
    Fill-only: id, videoId, source and every other field stay; user overrides apply at read time."""
    ids = [i for i in dict.fromkeys(track_ids) if i.startswith(RESOLVE_PREFIXES)]
    if not ids or not art:
        return []
    marks = ", ".join(f":i{n}" for n in range(len(ids)))
    changed = session.execute(text(
        "UPDATE tracks SET data = json_set(data, '$.artworkUrl', :art) "
        f"WHERE id IN ({marks}) AND json_extract(data, '$.artworkUrl') IS NULL RETURNING id"
    ), {"art": art, **{f"i{n}": i for n, i in enumerate(ids)}}).scalars().all()
    session.commit()
    return list(changed)
