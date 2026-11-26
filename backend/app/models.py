"""All SQLModel tables. Track payloads are stored as the full Track JSON."""
from __future__ import annotations

from datetime import datetime, timezone

from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(SQLModel, table=True):
    __tablename__ = "users"
    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(unique=True, index=True)
    password_hash: str
    is_admin: bool = False
    created_at: datetime = Field(default_factory=utcnow)


class SessionRow(SQLModel, table=True):
    __tablename__ = "sessions"
    token_hash: str = Field(primary_key=True)
    user_id: int = Field(foreign_key="users.id", index=True)
    created_at: datetime = Field(default_factory=utcnow)


class OverlayToken(SQLModel, table=True):
    """Secret for the public stream overlay (read-only now playing). Stored as is, not hashed:
    Settings shows the overlay URL again. Regenerating replaces the row."""
    __tablename__ = "overlay_tokens"
    user_id: int = Field(foreign_key="users.id", primary_key=True)
    token: str = Field(unique=True, index=True)
    created_at: datetime = Field(default_factory=utcnow)


class TrackRow(SQLModel, table=True):
    __tablename__ = "tracks"
    id: str = Field(primary_key=True)
    data: str  # Track JSON (camelCase)
    updated_at: datetime = Field(default_factory=utcnow)


class Like(SQLModel, table=True):
    __tablename__ = "likes"
    user_id: int = Field(foreign_key="users.id", primary_key=True)
    track_id: str = Field(foreign_key="tracks.id", primary_key=True)
    created_at: datetime = Field(default_factory=utcnow, index=True)


class SavedAlbum(SQLModel, table=True):
    __tablename__ = "saved_albums"
    user_id: int = Field(foreign_key="users.id", primary_key=True)
    browse_id: str = Field(primary_key=True)
    data: str  # AlbumSummary JSON
    created_at: datetime = Field(default_factory=utcnow, index=True)


class SavedArtist(SQLModel, table=True):
    __tablename__ = "saved_artists"
    user_id: int = Field(foreign_key="users.id", primary_key=True)
    browse_id: str = Field(primary_key=True)
    data: str  # ArtistSummary JSON
    created_at: datetime = Field(default_factory=utcnow, index=True)


class Playlist(SQLModel, table=True):
    __tablename__ = "playlists"
    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="users.id", index=True)
    name: str
    cover_file: str | None = None
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class PlaylistEntry(SQLModel, table=True):
    __tablename__ = "playlist_entries"
    id: int | None = Field(default=None, primary_key=True)
    playlist_id: int = Field(foreign_key="playlists.id", index=True)
    track_id: str = Field(foreign_key="tracks.id")
    position: int = 0
    added_at: datetime = Field(default_factory=utcnow)


class HistoryRow(SQLModel, table=True):
    __tablename__ = "history"
    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="users.id", index=True)
    track_id: str = Field(foreign_key="tracks.id")
    played_at: datetime = Field(default_factory=utcnow, index=True)
    position: float | None = None
    # Imported plays only: "spotify_import" (Extended streaming history) or "spotify_import_short"
    # (Account data). Live plays leave it NULL. Undo deletes by it; dedupe is unique per marker.
    source: str | None = None
    seconds: float | None = None  # seconds actually played (imports); NULL = the track's duration
    # Live plays: what the queue was started from ("/playlist/12", "Road trip"), so home can credit playlists.
    context_route: str | None = None
    context_label: str | None = None
    # Counts as a stream (`listens.is_stream`), decided at write time; NULL (older rows) counts.
    stream: bool | None = None
    end_reason: str | None = None  # "finished" | "skipped" | "stopped"; NULL = unknown
    # Live plays: the client's id for one listen, so later updates (end of play) land on its row.
    play_id: str | None = None


class ResumeRow(SQLModel, table=True):
    __tablename__ = "resume"
    user_id: int = Field(foreign_key="users.id", primary_key=True)
    track_id: str = Field(primary_key=True)
    position: float
    updated_at: datetime = Field(default_factory=utcnow)


class MixtapeOverride(SQLModel, table=True):
    __tablename__ = "mixtape_overrides"
    video_id: str = Field(primary_key=True)
    entries: str  # MixtapeEntry[] JSON
    updated_at: datetime = Field(default_factory=utcnow)


class ShareRow(SQLModel, table=True):
    __tablename__ = "shares"
    id: int | None = Field(default=None, primary_key=True)
    from_user_id: int = Field(foreign_key="users.id")
    to_user_id: int = Field(foreign_key="users.id", index=True)
    kind: str  # "track" | "playlist"
    track_id: str | None = Field(default=None, foreign_key="tracks.id")
    playlist_id: int | None = Field(default=None, foreign_key="playlists.id")
    message: str | None = None
    created_at: datetime = Field(default_factory=utcnow, index=True)
    seen: bool = False
    # The recipient's copy once a playlist share is accepted: accepting again returns it.
    accepted_playlist_id: int | None = None


class ExternalCache(SQLModel, table=True):
    __tablename__ = "external_cache"
    key: str = Field(primary_key=True)
    value_json: str
    fetched_at: datetime = Field(default_factory=utcnow)


class TrackOverride(SQLModel, table=True):
    """Details a user corrected on a track (global: every user sees them). NULL = not overridden."""

    __tablename__ = "track_overrides"
    track_id: str = Field(primary_key=True)
    title: str | None = None
    artist: str | None = None
    artist_ids: str | None = None  # JSON list of artist browseIds; "[]" = unlinked on purpose
    album: str | None = None
    album_id: str | None = None
    explicit: bool | None = None
    track_number: int | None = None  # order inside a custom album
    artwork_url: str | None = None  # served form: "/api/img?u=…" or "/api/img/cover/<file>"
    updated_by: int | None = None  # users.id
    updated_at: datetime = Field(default_factory=utcnow)
    created_at: datetime | None = Field(default_factory=utcnow)  # first edit: custom album order


class AlbumOverride(SQLModel, table=True):
    """Album details a user corrected, keyed by album id (YT, `spotify:`, `itunes:`, `custom:`)."""

    __tablename__ = "album_overrides"
    album_id: str = Field(primary_key=True)
    artwork_url: str | None = None
    # The album's art before the override (when known): put back into never-stored tracks a
    # client sends while the override is on, so `tracks` keeps originals.
    original_artwork_url: str | None = None
    updated_by: int | None = None  # users.id
    updated_at: datetime = Field(default_factory=utcnow)
