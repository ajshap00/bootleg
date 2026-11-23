"""Track overrides: details a user corrected (title, artist and artist links, album, explicit).

Overrides are global (one private server: every user sees them) and are applied on the way
out, never stored into `tracks.data`: the stored row keeps the original so a reset restores it.
The whole table is small and lives in memory (`current`), reloaded on every write, so applying
it is a pure dict lookup (Connect, cached catalog responses) and never a query per track.

`artist_ids[0]` becomes the Track's `artistId` (the artist link and the stats identity); every
linked id puts the track in that artist's Unreleased section (see `routers/catalog.py`).
"""
from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Any, TypeVar

from pydantic import BaseModel
from sqlalchemy.engine import Engine
from sqlmodel import Session, select

from . import schemas as s
from .db import get_engine, run_db
from .models import TrackOverride

T = TypeVar("T")


@dataclass(frozen=True)
class Override:
    track_id: str
    title: str | None = None
    artist: str | None = None
    artist_ids: tuple[str, ...] | None = None
    album: str | None = None
    album_id: str | None = None
    explicit: bool | None = None
    updated_by: int | None = None
    updated_at: datetime | None = None

    @classmethod
    def from_row(cls, row: TrackOverride) -> Override:
        ids = tuple(json.loads(row.artist_ids)) if row.artist_ids is not None else None
        return cls(row.track_id, row.title, row.artist, ids, row.album, row.album_id, row.explicit,
                   row.updated_by, row.updated_at)

    def patch(self) -> dict[str, Any]:
        """The Track fields (snake_case) this override sets."""
        out: dict[str, Any] = {}
        if self.title is not None:
            out["title"] = self.title
        if self.artist is not None:
            out["artist"] = self.artist
        if self.artist_ids is not None:
            out["artist_id"] = self.artist_ids[0] if self.artist_ids else None
        if self.album is not None:
            out["album"] = self.album
        if self.album_id is not None:
            out["album_id"] = self.album_id
        if self.explicit is not None:
            out["explicit"] = self.explicit
        return out


Overrides = dict[str, Override]
_lock = threading.Lock()
_cache: tuple[Engine, Overrides] | None = None


def _read(session: Session) -> Overrides:
    return {r.track_id: Override.from_row(r) for r in session.exec(select(TrackOverride)).all()}


def current(session: Session | None = None) -> Overrides:
    """Every override (sync, blocking on a cold cache: call from a thread or a sync route)."""
    global _cache
    engine = get_engine()
    hit = _cache
    if hit is not None and hit[0] is engine:
        return hit[1]
    if session is not None:
        fresh = _read(session)
    else:
        with Session(engine) as own:
            fresh = _read(own)
    with _lock:
        _cache = (engine, fresh)
    return fresh


def cached() -> Overrides:
    """Every override without touching the database ({} until first loaded)."""
    hit = _cache
    return hit[1] if hit is not None and hit[0] is get_engine() else {}


async def load() -> Overrides:
    hit = _cache
    if hit is not None and hit[0] is get_engine():
        return hit[1]
    return await run_db(current)


def reload(session: Session) -> Overrides:
    """Call after a write, inside the writing session (after commit)."""
    global _cache
    with _lock:
        _cache = (get_engine(), _read(session))
        return _cache[1]


def apply_track(track: s.Track, ovs: Overrides) -> s.Track:
    ov = ovs.get(track.id)
    return track.model_copy(update=ov.patch()) if ov else track


def apply(obj: T, ovs: Overrides) -> T:
    """`obj` with every Track inside it (models, lists) overridden. Copies; never mutates, so
    cached responses stay original. Returns `obj` itself when nothing in it is overridden."""
    if not ovs:
        return obj
    return _walk(obj, ovs)


def _walk(obj: Any, ovs: Overrides) -> Any:
    if isinstance(obj, s.Track):
        return apply_track(obj, ovs)
    if isinstance(obj, list):
        out = [_walk(v, ovs) for v in obj]
        return out if any(a is not b for a, b in zip(out, obj)) else obj
    if isinstance(obj, BaseModel):
        changed = {}
        for name in type(obj).model_fields:
            value = getattr(obj, name)
            if isinstance(value, (BaseModel, list)):
                new = _walk(value, ovs)
                if new is not value:
                    changed[name] = new
        return obj.model_copy(update=changed) if changed else obj
    return obj


async def apply_overrides(obj: T) -> T:
    return apply(obj, await load())


_CAMEL = {"title": "title", "artist": "artist", "artist_id": "artistId", "album": "album",
          "album_id": "albumId", "explicit": "explicit"}


def apply_json(track_id: str, data: str, ovs: Overrides) -> str:
    """Stored Track JSON (camelCase) with its override applied."""
    ov = ovs.get(track_id)
    if ov is None:
        return data
    d = json.loads(data)
    for k, v in ov.patch().items():
        d[_CAMEL[k]] = v
    return json.dumps(d)


def keep_original(stored: s.Track, incoming: s.Track, ov: Override) -> s.Track:
    """`incoming` (a client copy, likely already overridden) with the overridden fields put back
    to the stored originals, so saving it never writes override values into `tracks`."""
    return incoming.model_copy(update={k: getattr(stored, k) for k in ov.patch()})
