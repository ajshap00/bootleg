"""Custom albums: songs whose override names an album with no real album id, grouped by
(primary artist, album name) under a derived `custom:` id (see `overrides.custom_album_id`).

Nothing is stored for a custom album itself: it exists while at least one override names it, so
renaming one song's album moves only that song. Sync helpers: call through `run_db`.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from sqlmodel import Session

from . import catalog_merge as cm
from . import overrides
from . import schemas as s
from .db import get_engine
from .tracks_repo import load_tracks


@dataclass
class CustomAlbum:
    id: str
    title: str
    artist: str
    artist_id: str | None
    linked: set[str] = field(default_factory=set)  # every artist id a member links (or has)
    tracks: list[s.Track] = field(default_factory=list)  # served (overridden), in album order
    artwork_url: str | None = None
    original_artwork_url: str | None = None  # the first song's stored art (before any override)

    def summary(self) -> s.AlbumSummary:
        return s.AlbumSummary(browse_id=self.id, title=self.title, artist=self.artist, artwork_url=self.artwork_url,
                              kind="album", explicit=any(t.explicit for t in self.tracks))

    def page(self) -> s.AlbumPage:
        return s.AlbumPage(browse_id=self.id, kind="album", title=self.title, artist=self.artist,
                           artist_id=self.artist_id, artwork_url=self.artwork_url, track_count=len(self.tracks),
                           duration=sum(t.duration for t in self.tracks), tracks=self.tracks)


def _order(ov: overrides.Override) -> tuple[bool, int, datetime, str]:
    """Track number first (unnumbered last), then the date the override was first saved."""
    return (ov.track_number is None, ov.track_number or 0, ov.created_at or ov.updated_at or datetime.min, ov.track_id)


def groups(session: Session) -> list[CustomAlbum]:
    """Every custom album, most recently started first."""
    ovs = overrides.current(session)
    arts = overrides.album_arts(session)
    members = sorted((o for o in ovs.values() if o.custom), key=_order)
    stored = load_tracks(session, [o.track_id for o in members], raw=True)
    by_id: dict[str, CustomAlbum] = {}
    for ov in members:
        original = stored.get(ov.track_id)
        if original is None:
            continue
        served = overrides.apply_track(original, ovs, arts)
        album_id = served.album_id or ""
        album = by_id.get(album_id)
        if album is None:
            album = by_id[album_id] = CustomAlbum(album_id, "", served.artist, served.artist_id)
        album.tracks.append(served)
        album.original_artwork_url = album.original_artwork_url or original.artwork_url
        album.linked.update(ov.artist_ids if ov.artist_ids is not None else [original.artist_id or ""])
    for album in by_id.values():
        album.linked.discard("")
        # The name as the song that started the album spells it.
        album.title = ovs[min(album.tracks, key=lambda t: ovs[t.id].created_at or datetime.min).id].album or ""
        art = arts.get(album.id)
        album.artwork_url = art.artwork_url if art else next((t.artwork_url for t in album.tracks if t.artwork_url), None)
    started = {a.id: max((ovs[t.id].created_at or datetime.min) for t in a.tracks) for a in by_id.values()}
    return sorted(by_id.values(), key=lambda a: started[a.id], reverse=True)


def find(session: Session, album_id: str) -> CustomAlbum | None:
    return next((a for a in groups(session) if a.id == album_id), None)


def page(session: Session, album_id: str) -> s.AlbumPage | None:
    album = find(session, album_id)
    return album.page() if album else None


def for_artist(session: Session, browse_id: str, real_titles: list[str]) -> list[s.AlbumSummary]:
    """Custom albums linked to this artist, minus any that repeat one of the artist's real releases."""
    return [a.summary() for a in groups(session)
            if (a.artist_id == browse_id or browse_id in a.linked)
            and not any(same_release(a.title, real) for real in real_titles)]


def same_release(custom: str, real: str) -> bool:
    """A custom album name that only repeats a real release ("Tha Carter V (Deluxe)"), not one
    that extends it ("Tha Carter V Leaks")."""
    a, b = cm.strip_edition(custom), cm.strip_edition(real)
    # Non-Latin or punctuation-only names normalize to "": compare them casefolded instead.
    return (cm.norm(a) or overrides.album_key(a)) == (cm.norm(b) or overrides.album_key(b))


def page_session(album_id: str) -> s.AlbumPage | None:
    with Session(get_engine()) as session:
        return page(session, album_id)


def for_artist_session(browse_id: str, real_titles: list[str]) -> list[s.AlbumSummary]:
    with Session(get_engine()) as session:
        return for_artist(session, browse_id, real_titles)
