"""Track overrides: details a user corrected (title, artist and artist links, album, explicit).

Overrides are global (one private server: every user sees them) and are applied on the way
out, never stored into `tracks.data`: the stored row keeps the original so a reset restores it.
The whole table is small and lives in memory (`current`), reloaded on every write, so applying
it is a pure dict lookup (Connect, cached catalog responses) and never a query per track.

`artist_ids[0]` becomes the Track's `artistId` (the artist link and the stats identity); every
linked id puts the track in that artist's Unreleased section (see `routers/catalog.py`).

An album name with no album id is a custom album: the served `albumId` is derived
(`custom_album_id`), so songs sharing a name and primary artist group into one album page
(`custom_albums.py`) and renaming one song moves only that song. Album artwork overrides
(`album_overrides`, keyed by album id) apply to album models and to that album's tracks unless
the song has its own artwork override.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from typing import Any, TypeVar

from pydantic import BaseModel
from sqlalchemy.engine import Engine
from sqlmodel import Session, select

from . import schemas as s
from .db import get_engine, run_db
from .models import AlbumOverride, TrackOverride

T = TypeVar("T")
CUSTOM_PREFIX = "custom:"


def album_key(name: str) -> str:
    """Grouping key of a custom album name: case and spacing ignored."""
    return " ".join(name.casefold().split())


def custom_album_id(album: str, artist_key: str) -> str:
    """`custom:<slug>-<hash>`: URL-safe, short, stable for (primary artist, album name)."""
    key = album_key(album)
    ascii_ = unicodedata.normalize("NFKD", key).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_).strip("-")[:40].strip("-") or "album"
    digest = hashlib.sha1(f"{artist_key}\n{key}".encode()).hexdigest()[:10]
    return f"{CUSTOM_PREFIX}{slug}-{digest}"


@dataclass(frozen=True)
class Override:
    track_id: str
    title: str | None = None
    artist: str | None = None
    artist_ids: tuple[str, ...] | None = None
    album: str | None = None
    album_id: str | None = None
    explicit: bool | None = None
    track_number: int | None = None
    artwork_url: str | None = None
    updated_by: int | None = None
    updated_at: datetime | None = None
    created_at: datetime | None = None

    @classmethod
    def from_row(cls, row: TrackOverride) -> Override:
        ids = tuple(json.loads(row.artist_ids)) if row.artist_ids is not None else None
        return cls(row.track_id, row.title, row.artist, ids, row.album, row.album_id, row.explicit,
                   row.track_number, row.artwork_url, row.updated_by, row.updated_at,
                   row.created_at or row.updated_at)

    @property
    def custom(self) -> bool:
        """A typed album name with no real album picked: the track joins a custom album."""
        return self.album is not None and self.album_id is None

    def artist_key(self, artist_id: str | None, artist: str) -> str:
        """Who a custom album belongs to: the first linked artist, else the track's own artist id,
        else the (corrected) artist name."""
        if self.artist_ids:
            return self.artist_ids[0]
        if self.artist_ids is None and artist_id:
            return artist_id
        return "name:" + album_key(self.artist or artist)

    def patch(self, artist_id: str | None = None, artist: str = "") -> dict[str, Any]:
        """The Track fields (snake_case) this override sets, given the stored track's artist."""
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
        elif self.custom:
            out["album_id"] = custom_album_id(self.album or "", self.artist_key(artist_id, artist))
        if self.explicit is not None:
            out["explicit"] = self.explicit
        if self.artwork_url is not None:
            out["artwork_url"] = self.artwork_url
        return out


@dataclass(frozen=True)
class AlbumArt:
    album_id: str
    artwork_url: str | None = None
    original_artwork_url: str | None = None

    @classmethod
    def from_row(cls, row: AlbumOverride) -> AlbumArt:
        return cls(row.album_id, row.artwork_url, row.original_artwork_url)


AlbumArts = dict[str, AlbumArt]


Overrides = dict[str, Override]
_lock = threading.Lock()
_cache: tuple[Engine, Overrides, AlbumArts] | None = None


def _read(session: Session) -> tuple[Overrides, AlbumArts]:
    ovs = {r.track_id: Override.from_row(r) for r in session.exec(select(TrackOverride)).all()}
    arts = {r.album_id: AlbumArt.from_row(r) for r in session.exec(select(AlbumOverride)).all()
            if r.artwork_url}
    return ovs, arts


def _state(session: Session | None = None) -> tuple[Overrides, AlbumArts]:
    global _cache
    engine = get_engine()
    hit = _cache
    if hit is not None and hit[0] is engine:
        return hit[1], hit[2]
    if session is not None:
        fresh = _read(session)
    else:
        with Session(engine) as own:
            fresh = _read(own)
    with _lock:
        _cache = (engine, *fresh)
    return fresh


def current(session: Session | None = None) -> Overrides:
    """Every track override (sync, blocking on a cold cache: call from a thread or a sync route)."""
    return _state(session)[0]


def album_arts(session: Session | None = None) -> AlbumArts:
    """Every album artwork override (sync, like `current`)."""
    return _state(session)[1]


def cached() -> Overrides:
    """Every override without touching the database ({} until first loaded)."""
    hit = _cache
    return hit[1] if hit is not None and hit[0] is get_engine() else {}


def cached_arts() -> AlbumArts:
    hit = _cache
    return hit[2] if hit is not None and hit[0] is get_engine() else {}


async def load() -> Overrides:
    hit = _cache
    if hit is not None and hit[0] is get_engine():
        return hit[1]
    return await run_db(current)


def reload(session: Session) -> Overrides:
    """Call after a write, inside the writing session (after commit)."""
    global _cache
    with _lock:
        _cache = (get_engine(), *_read(session))
        return _cache[1]


def effective(track: s.Track, ov: Override | None, arts: AlbumArts) -> dict[str, Any]:
    """Every Track field (snake_case) served differently from the stored `track`: its override,
    the derived custom album id, and the album's artwork override unless the song has its own."""
    out = ov.patch(track.artist_id, track.artist) if ov else {}
    if "artwork_url" not in out:
        album_id = out.get("album_id", track.album_id)
        art = arts.get(album_id) if album_id else None
        if art is not None:
            out["artwork_url"] = art.artwork_url
    return out


def apply_track(track: s.Track, ovs: Overrides, arts: AlbumArts | None = None) -> s.Track:
    arts = cached_arts() if arts is None else arts
    ov = ovs.get(track.id)
    if ov is None and not arts:
        return track
    patch = effective(track, ov, arts)
    return track.model_copy(update=patch) if patch else track


def apply(obj: T, ovs: Overrides, arts: AlbumArts | None = None) -> T:
    """`obj` with every Track inside it (models, lists) overridden, and album artwork overrides on
    album models (`browse_id`/`album_id`). Copies; never mutates, so cached responses stay
    original. Returns `obj` itself when nothing in it is overridden."""
    arts = cached_arts() if arts is None else arts
    if not ovs and not arts:
        return obj
    return _walk(obj, ovs, arts)


# Models whose `browse_id` is an artist, never an album.
_NOT_ALBUMS = (s.ArtistSummary, s.ArtistPage)


def _album_art(obj: BaseModel, arts: AlbumArts) -> str | None:
    if not arts or isinstance(obj, _NOT_ALBUMS) or "artwork_url" not in type(obj).model_fields:
        return None
    for key in ("browse_id", "album_id"):
        value = getattr(obj, key, None)
        if isinstance(value, str) and value in arts:
            return arts[value].artwork_url
    return None


def _walk(obj: Any, ovs: Overrides, arts: AlbumArts) -> Any:
    if isinstance(obj, s.Track):
        return apply_track(obj, ovs, arts)
    if isinstance(obj, list):
        out = [_walk(v, ovs, arts) for v in obj]
        return out if any(a is not b for a, b in zip(out, obj)) else obj
    if isinstance(obj, BaseModel):
        changed: dict[str, Any] = {}
        art = _album_art(obj, arts)
        if art is not None and art != getattr(obj, "artwork_url"):
            changed["artwork_url"] = art
        for name in type(obj).model_fields:
            value = getattr(obj, name)
            if isinstance(value, (BaseModel, list)):
                new = _walk(value, ovs, arts)
                if new is not value:
                    changed[name] = new
        return obj.model_copy(update=changed) if changed else obj
    return obj


async def apply_overrides(obj: T) -> T:
    await load()
    return apply(obj, cached(), cached_arts())


_CAMEL = {"title": "title", "artist": "artist", "artist_id": "artistId", "album": "album",
          "album_id": "albumId", "explicit": "explicit", "artwork_url": "artworkUrl"}


def apply_json(track_id: str, data: str, ovs: Overrides, arts: AlbumArts | None = None) -> str:
    """Stored Track JSON (camelCase) with its override (and album artwork override) applied."""
    arts = cached_arts() if arts is None else arts
    ov = ovs.get(track_id)
    if ov is None and not arts:
        return data
    d = json.loads(data)
    patch = ov.patch(d.get("artistId"), d.get("artist") or "") if ov else {}
    if "artwork_url" not in patch:
        art = arts.get(patch.get("album_id", d.get("albumId")) or "")
        if art is not None:
            patch["artwork_url"] = art.artwork_url
    if not patch:
        return data
    for k, v in patch.items():
        d[_CAMEL[k]] = v
    return json.dumps(d)


def keep_original(stored: s.Track | None, incoming: s.Track, ov: Override | None, arts: AlbumArts) -> s.Track:
    """`incoming` (a client copy, likely already overridden) with the overridden fields put back
    to the stored originals, so saving it never writes override values into `tracks`. A track
    never stored before only has album artwork to undo (track overrides need a stored original)."""
    if stored is not None:
        fields = effective(stored, ov, arts)
        return incoming.model_copy(update={k: getattr(stored, k) for k in fields}) if fields else incoming
    art = arts.get(incoming.album_id or "")
    if art is not None and art.original_artwork_url and incoming.artwork_url == art.artwork_url:
        return incoming.model_copy(update={"artwork_url": art.original_artwork_url})
    return incoming
