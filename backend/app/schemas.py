"""Wire models. JSON is camelCase and mirrors frontend/src/api/types.ts exactly."""
from __future__ import annotations

from typing import Annotated, Any, Literal
from urllib.parse import quote

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, PrivateAttr, model_serializer
from pydantic.alias_generators import to_camel

# spotify (imported history or catalog tracks) and itunes (Apple catalog tracks) are not playable:
# clients resolve them first (GET /api/resolve/{id}).
Source = Literal["ytmusic", "youtube", "soundcloud", "spotify", "itunes"]
Label = Literal["official", "mixtape", "live", "remix", "sped_up", "slowed", "fan_made", "leak"]
AlbumKind = Literal["album", "single", "ep", "playlist", "mixtape"]


class Camel(BaseModel):
    # NaN/Infinity never round-trips: pydantic stores it as null, which then fails every read.
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, allow_inf_nan=False)


def proxy_url(url: str | None) -> str | None:
    """Rewrite an artwork URL to the same-origin image proxy."""
    if not url:
        return None
    if url.startswith("/api/img"):
        return url
    return f"/api/img?u={quote(url, safe='')}"


MAX_ARTWORK_URL = 2000  # a plain external URL; its proxied form is up to 3x longer


def served_artwork(url: str | None) -> str | None:
    """A track's artwork as browsers may load it: same-origin paths as they are, external http(s)
    URLs through the image proxy (which applies the host allowlist), anything else dropped. So a
    client-sent Track never makes another user's browser fetch an arbitrary host."""
    if not url:
        return None
    if url.startswith("/"):  # same origin, unless browsers would read it as `//host` (they drop
        # tabs and newlines and treat a backslash as `/`)
        if url.startswith("//") or "\\" in url or any(ord(c) <= 0x20 for c in url):
            return None
        return url if len(url) <= 3 * MAX_ARTWORK_URL + 20 else None
    if url.lower().startswith(("https://", "http://")) and len(url) <= MAX_ARTWORK_URL:
        return proxy_url(url)
    return None


# Bounds for Track text: far above any real value (titles top out around 150 characters) but
# small enough that a client cannot store megabytes in one row.
Id = Annotated[str, Field(max_length=200)]
RefId = Annotated[str, Field(max_length=500)]  # artist/album ids: custom album ids carry a name slug
Text = Annotated[str, Field(max_length=1000)]


class Track(Camel):
    id: Id
    video_id: Id
    source: Source
    title: Text
    original_title: Text
    artist: Text
    artist_id: RefId | None = None
    album: Text | None = None
    album_id: RefId | None = None
    duration: float = Field(default=0, ge=0)
    artwork_url: Annotated[str | None, Field(max_length=8000), AfterValidator(served_artwork)] = None
    labels: list[Label] = Field(default=[], max_length=20)
    segment_start: float | None = Field(default=None, ge=0)
    segment_end: float | None = Field(default=None, ge=0)
    parent_video_id: Id | None = None
    views: int | None = None
    explicit: bool = False


class User(Camel):
    id: int
    username: str
    is_admin: bool


class AlbumSummary(Camel):
    browse_id: str
    title: str
    artist: str = ""
    year: str | None = None
    artwork_url: str | None = None
    kind: AlbumKind = "album"
    explicit: bool = False


class ArtistSummary(Camel):
    browse_id: str
    name: str
    artwork_url: str | None = None
    subscribers: str | None = None


class YtPlaylistSummary(Camel):
    playlist_id: str
    title: str
    author: str | None = None
    artwork_url: str | None = None
    count: str | None = None


class TopResult(Camel):
    type: Literal["track", "album", "artist", "playlist"]
    track: Track | None = None
    album: AlbumSummary | None = None
    artist: ArtistSummary | None = None
    playlist: YtPlaylistSummary | None = None

    @model_serializer(mode="wrap")
    def _drop_none(self, handler):  # noqa: ANN001
        # Discriminated union on the wire: only `type` and its payload key.
        return {k: v for k, v in handler(self).items() if v is not None}


class SearchResults(Camel):
    query: str
    top: TopResult | None = None
    songs: list[Track] = []
    albums: list[AlbumSummary] = []
    artists: list[ArtistSummary] = []
    playlists: list[YtPlaylistSummary] = []
    youtube: list[Track] = []
    # True when an upstream call failed or timed out: clients should refetch soon.
    degraded: bool = False
    # True when Spotify picked the official songs/albums/artists and their order (see API.md).
    spotify: bool = False
    # Cached genres of the artists credited in the results, keyed by the exact `artist` / `name`
    # string shown; artists without cached genres are absent. Added per request, never cached.
    artist_genres: dict[str, list[str]] = {}


class TasteArtist(Camel):
    name: str
    artist_id: str | None = None
    weight: float  # 0..1, the top artist is 1


class TasteGenre(Camel):
    name: str
    weight: float  # 0..1, the top genre is 1


class TasteProfile(Camel):
    """`GET /api/me/taste`: what this user listens to most (see API.md "Personalized search")."""

    artists: list[TasteArtist] = []
    genres: list[TasteGenre] = []
    updated_at: str


class PersonalHit(Camel):
    track: Track
    plays: int = 0  # this user's streams
    liked: bool = False
    origin: Literal["library", "unreleased"]


class PersonalResults(Camel):
    """`GET /api/search/personal` and `/api/search/unreleased`."""

    query: str
    tracks: list[PersonalHit] = []


class SoundCloudResults(Camel):
    """`/api/search/soundcloud`: playable tracks and sets (sets open via /api/ytplaylist/sc:<id>)."""

    tracks: list[Track] = []
    sets: list[YtPlaylistSummary] = []


class ArtistPage(Camel):
    browse_id: str
    name: str
    description: str | None = None
    header_url: str | None = None
    artwork_url: str | None = None
    subscribers: str | None = None
    top_songs: list[Track] = []
    albums: list[AlbumSummary] = []
    singles: list[AlbumSummary] = []
    from_youtube: list[Track] = []
    unreleased: list[Track] = []  # always empty: see UnreleasedResults (GET /api/artist/{id}/unreleased)
    custom_albums: list[AlbumSummary] = []  # albums users named in track overrides (`custom:` ids)
    related: list[ArtistSummary] = []  # YT Music's "Fans might also like"; empty for other sources
    # Served from the stored copy while a rebuild runs: the client asks again shortly. Never stored.
    stale: bool = False


class UnreleasedResults(Camel):
    tracks: list[Track] = []
    degraded: bool = False  # a search failed or is still running, or released songs not known yet


class AlbumPage(Camel):
    browse_id: str
    kind: AlbumKind = "album"
    title: str
    artist: str = ""
    artist_id: str | None = None
    year: str | None = None
    artwork_url: str | None = None
    description: str | None = None
    track_count: int = 0
    duration: float = 0
    tracks: list[Track] = []


class LyricLine(Camel):
    t: float
    text: str


class Lyrics(Camel):
    synced: list[LyricLine] | None = None
    plain: str | None = None
    source: Literal["lrclib", "lrcmux", "netease", "ytmusic", "genius", "azlyrics"]
    # What `synced` was timed to (`lyrics.Timing`), for `lyrics.synced_fits`; never sent.
    _timing: Any = PrivateAttr(default=None)


class SyncedLyricsTrack(Camel):
    video_id: Id  # the id lyrics are looked up by (a segment's own id)
    duration: float = Field(ge=0, le=86400)
    # What the lyrics route looks it up by; with them, a row not looked up yet is queued for the warm-up.
    title: str | None = Field(default=None, max_length=500)
    artist: str | None = Field(default=None, max_length=500)


class SyncedLyricsQuery(Camel):
    tracks: list[SyncedLyricsTrack] = Field(max_length=500)


class SyncedLyricsIds(Camel):
    ids: list[str] = []


class Credit(Camel):
    name: str
    roles: list[str] = []


class SongCredits(Camel):
    """GET /api/credits: empty lists when no confident Genius match exists."""
    performers: list[Credit] = []
    writers: list[Credit] = []
    producers: list[Credit] = []
    url: str | None = None  # the Genius song page the credits came from


class MixtapeEntry(Camel):
    title: str
    artist: str | None = None
    start: float = Field(ge=0, le=7 * 86400)  # a week: far past any real upload


class Mixtape(Camel):
    video_id: str
    title: str
    artist: str
    artwork_url: str | None = None
    duration: float = 0
    source: Literal["manual", "chapters", "description", "none"]
    entries: list[MixtapeEntry] = []
    tracks: list[Track] = []


class PlaylistSummary(Camel):
    id: int
    name: str
    track_count: int
    cover_url: str | None = None
    mosaic: list[str] = []
    updated_at: str


class PlaylistEntry(Camel):
    entry_id: int
    position: int
    added_at: str
    track: Track


class Playlist(PlaylistSummary):
    entries: list[PlaylistEntry] = []
    duration: float = 0


class HistoryEntry(Camel):
    id: int
    played_at: str
    position: float | None = None
    track: Track
    context_route: str | None = None
    context_label: str | None = None


class StatRange(Camel):
    days: int | None = None  # 7/30/90/180/365, 0 = all time; None for a custom range
    start: str | None = None  # first local day included (ISO date); None = since the first play
    end: str  # last local day included (ISO date)


class StatTotals(Camel):
    streams: int = 0
    seconds: float = 0
    tracks: int = 0
    artists: int = 0
    albums: int = 0
    days_active: int = 0


class StatPoint(Camel):
    start: str  # ISO date of the bucket's first day
    streams: int
    seconds: float


class StatTimeline(Camel):
    bucket: Literal["day", "week", "month"]
    points: list[StatPoint]


class TrackStat(Camel):
    rank: int
    track: Track
    streams: int
    seconds: float
    artist_key: str
    album_key: str | None = None


class LoveStat(Camel):
    rank: int
    track: Track
    streams: int
    early_skips: int  # plays skipped with under 10 s heard
    early_skip_rate: float  # early_skips / (streams + early_skips), 0..1
    artist_key: str
    album_key: str | None = None


class LoveStats(Camel):
    range: StatRange
    loved: list[LoveStat]
    skipped: list[LoveStat]


class ArtistStat(Camel):
    rank: int
    key: str
    name: str
    artist_id: str | None = None
    artwork_url: str | None = None
    streams: int
    seconds: float
    genres: list[str] = []


class AlbumStat(Camel):
    rank: int
    key: str
    title: str
    artist: str
    artist_key: str
    album_id: str | None = None
    artwork_url: str | None = None
    streams: int
    seconds: float


class GenreStat(Camel):
    rank: int
    genre: str
    streams: int
    seconds: float
    artist_count: int
    artists: list[str] = []  # top 3 names
    artwork_urls: list[str] = []  # top artists' artwork, for a mosaic


class StatsOverview(Camel):
    range: StatRange
    sort: Literal["streams", "minutes"]
    totals: StatTotals
    timeline: StatTimeline
    tracks: list[TrackStat]
    artists: list[ArtistStat]
    albums: list[AlbumStat]
    genres: list[GenreStat]
    genres_partial: bool = False


class ArtistStats(Camel):
    range: StatRange
    sort: Literal["streams", "minutes"]
    artist: ArtistStat  # rank 0 = no plays in the range
    artist_count: int  # artists played in the range
    totals: StatTotals
    first_played: str | None = None  # all time
    last_played: str | None = None
    timeline: StatTimeline
    tracks: list[TrackStat]
    albums: list[AlbumStat]


class AlbumStats(Camel):
    range: StatRange
    sort: Literal["streams", "minutes"]
    album: AlbumStat
    album_count: int
    totals: StatTotals
    first_played: str | None = None
    last_played: str | None = None
    timeline: StatTimeline
    tracks: list[TrackStat]


class GenreStats(Camel):
    range: StatRange
    sort: Literal["streams", "minutes"]
    genre: GenreStat
    totals: StatTotals
    timeline: StatTimeline
    artists: list[ArtistStat]
    tracks: list[TrackStat]
    genres_partial: bool = False


class SpotifyQuery(Camel):
    title: str
    artist: str
    album: str | None = None
    duration: float | None = None
    local: bool = False


class SpotifyMatch(Camel):
    row: int
    query: SpotifyQuery
    match: Track | None = None
    alternatives: list[Track] = []
    confidence: float
    needs_review: bool


class ImportRange(Camel):
    from_: str | None = Field(None, alias="from")
    to: str | None = None


class SpotifyHistoryImport(Camel):
    plays_imported: int
    plays_skipped_short: int  # under 30 s and not an early skip: not kept
    skips_added: int = 0  # early skips (under 10 s, skipped): kept as skips, never counted as streams
    skipped_other: int  # podcasts, videos, rows without a track
    duplicates: int  # already imported, repeated in the upload, or covered by Extended history
    tracks: int
    artists: int
    range: ImportRange


class SpotifyImportPreview(Camel):
    name: str
    matches: list[SpotifyMatch] = []


class ImportChange(Camel):
    """A YouTube playlist entry swapped for a better listing (`original` is None when the video was gone)."""

    original_title: str
    original: Track | None = None
    replacement: Track


class YoutubeImportReport(Camel):
    kept: int = 0  # imported as-is
    upgraded: int = 0  # a video swapped for the official YT Music song
    replaced: int = 0  # an unavailable video replaced by a search match
    missing: int = 0  # an unavailable video with no confident match (left out)
    upgrades: list[ImportChange] = []
    replacements: list[ImportChange] = []
    missing_titles: list[str] = []


class YoutubeImport(Playlist):
    report: YoutubeImportReport


class Share(Camel):
    id: int
    from_: User
    kind: Literal["track", "playlist"]
    track: Track | None = None
    playlist: PlaylistSummary | None = None
    message: str | None = None
    created_at: str
    seen: bool
    # Recipient; filled on GET /api/shares/sent, null on inbox rows.
    to: User | None = None

    model_config = ConfigDict(
        alias_generator=lambda n: "from" if n == "from_" else to_camel(n),
        populate_by_name=True,
    )


class VideoInfo(Camel):
    """Result of a yt-dlp video lookup used by mixtape detection."""

    video_id: str
    title: str
    channel: str
    duration: float = 0
    description: str = ""
    thumbnail: str | None = None
    chapters: list[MixtapeEntry] = []


class ExtractionOK(Camel):
    ok: bool = True


class UnofficialRelease(Camel):
    id: str  # MusicBrainz release-group id, or "genius:<albumId>" for a project MusicBrainz lacks
    title: str
    year: str | None = None
    artwork_url: str | None = None


class UnofficialShelf(Camel):
    """GET /api/artist/{id}/unofficial."""
    releases: list[UnofficialRelease] = []
    degraded: bool = False  # still building, or failed and due a retry: the client asks again


class UnofficialTape(Camel):
    id: str
    title: str
    artist: str
    year: str | None = None
    artwork_url: str | None = None
    status: Literal["streaming", "video", "assembled", "not_found"]
    album_browse_id: str | None = None
    video_id: str | None = None
    tracks: list[Track] = []
    missing: list[str] = []


class TrackOverrideBody(Camel):
    """PUT /api/track-overrides/{id}: only the fields sent change; null or "" clears one.
    `track` = the client's copy, stored first when the server has never saved this track."""

    track: Track | None = None
    title: str | None = Field(default=None, max_length=300)
    artist: str | None = Field(default=None, max_length=300)
    artist_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] | None = Field(default=None, max_length=10)
    album: str | None = Field(default=None, max_length=300)
    album_id: str | None = Field(default=None, max_length=100)
    explicit: bool | None = None
    track_number: int | None = Field(default=None, ge=1, le=999)
    artwork_url: str | None = Field(default=None, max_length=2000)


class TrackOverrideBulkBody(TrackOverrideBody):
    """PATCH /api/track-overrides: the same partial change on every listed (stored) track."""

    track_ids: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(min_length=1, max_length=500)


class TrackOverride(Camel):
    track_id: str
    edited: bool
    title: str | None = None
    artist: str | None = None
    artist_ids: list[str] | None = None
    album: str | None = None
    album_id: str | None = None
    explicit: bool | None = None
    track_number: int | None = None
    artwork_url: str | None = None
    updated_by: str | None = None  # username
    updated_at: str | None = None
    original: Track | None = None  # the stored track without the override
    track: Track | None = None  # what every response serves now


AlbumSuggestionSource = Literal["custom", "artist", "library"]


class AlbumSuggestion(Camel):
    album_id: str  # `custom:…` for your custom albums, `unofficial:<id>` for an unofficial tape
    title: str
    artist: str = ""
    artist_id: str | None = None
    year: str | None = None
    artwork_url: str | None = None
    kind: AlbumKind = "album"
    source: AlbumSuggestionSource
    track_count: int | None = None  # custom: songs in it; library: your songs from it
    match: int = 0  # 0 exact, 1 prefix, 2 word prefix, 3 substring, 4 words in any order


class ArtworkSuggestion(Camel):
    url: str  # served form (`/api/img…`)
    label: str
    source: Literal["original", "album", "spotify", "apple", "youtube", "artist", "track", "soundcloud", "genius"]


class AlbumOverrideBody(Camel):
    artwork_url: str | None = Field(default=None, max_length=2000)


class AlbumOverride(Camel):
    album_id: str
    edited: bool
    artwork_url: str | None = None
    original_artwork_url: str | None = None
    updated_by: str | None = None  # username
    updated_at: str | None = None


class ArtworkUpload(Camel):
    url: str  # `/api/img/cover/<file>`: send it as an artworkUrl


class NewRelease(Camel):
    browse_id: str
    title: str
    artist: str
    artist_id: str | None = None
    release_date: str
    kind: AlbumKind
    track_count: int = 0
    artwork_url: str | None = None


class HomeNewReleases(Camel):
    items: list[NewRelease]
    pending: bool
    updated_at: str | None = None


class RediscoverAlbum(Camel):
    key: str
    title: str
    artist: str
    album_id: str
    artwork_url: str | None = None
    streams: int
    last_played_at: str


class RediscoverArtist(Camel):
    key: str
    name: str
    artist_id: str
    artwork_url: str | None = None
    streams: int
    last_played_at: str


class HomeRediscover(Camel):
    albums: list[RediscoverAlbum]
    artists: list[RediscoverArtist]


class ForYouArtist(Camel):
    name: str
    artist_id: str
    artwork_url: str | None = None
    because: str | None = None  # the user's artist whose songs led here


class ForYouMix(Camel):
    # "for-you" (the main mix), "new-for-you", "on-repeat", "repeat-rewind", "release-radar" or "genre:<slug>"
    id: str
    # for_you / genre: songs the user knows mixed with popular unplayed ones; new_for_you: unplayed only
    # (rebuilt weekly); on_repeat: most played lately; repeat_rewind: old favourites not played lately;
    # release_radar: new songs from the user's artists (rebuilt weekly, Fridays).
    kind: Literal["for_you", "new_for_you", "genre", "on_repeat", "repeat_rewind", "release_radar"] = "genre"
    genre: str | None = None  # the genre name as cached (lowercase), None for every other kind
    tracks: list[Track]
    # ISO time: the Monday (New for You) or Friday (Release Radar) its week began, else the last refresh.
    updated_at: str | None = None


class ForYouAlbum(Camel):
    album_id: str
    title: str
    artist: str
    artist_id: str | None = None
    artwork_url: str | None = None
    because: str | None = None  # the user's artist whose seed song led here


class HomeForYou(Camel):
    tracks: list[Track]  # = mixes[0].tracks (older clients)
    mixes: list[ForYouMix] = []
    albums: list[ForYouAlbum] = []
    artists: list[ForYouArtist]
    pending: bool
    updated_at: str | None = None


class DiveInAlbum(Camel):
    key: str
    title: str
    artist: str
    album_id: str
    artwork_url: str | None = None
    played_tracks: int
    track_count: int | None = None


class DiveInArtist(Camel):
    key: str
    name: str
    artist_id: str
    artwork_url: str | None = None
    played_tracks: int
    streams: int


class HomeDiveIn(Camel):
    albums: list[DiveInAlbum]
    artists: list[DiveInArtist]
