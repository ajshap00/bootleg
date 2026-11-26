// Shared API shapes. Must match docs/API.md and the backend's response models.

export type Source = 'ytmusic' | 'youtube' | 'soundcloud' | 'spotify' | 'itunes';

export type Label =
  | 'official'
  | 'mixtape'
  | 'live'
  | 'remix'
  | 'sped_up'
  | 'slowed'
  | 'fan_made'
  | 'leak';

export interface Track {
  /** videoId (`sc:<id>` for SoundCloud), or `${parentVideoId}@${segmentStart}` for mixtape segments */
  id: string;
  videoId: string;
  source: Source;
  title: string; // cleaned display title
  originalTitle: string;
  artist: string;
  artistId?: string | null;
  album?: string | null;
  albumId?: string | null;
  duration: number; // seconds (segment length for segments)
  artworkUrl?: string | null; // already proxied: /api/img?u=...
  labels: Label[];
  segmentStart?: number | null;
  segmentEnd?: number | null;
  parentVideoId?: string | null;
  /** YouTube view count when known (fan uploads; used to rank Unreleased) */
  views?: number | null;
  /** Marked explicit by the source (YT Music "E" badge) */
  explicit?: boolean;
}

export interface User {
  id: number;
  username: string;
  isAdmin: boolean;
}

export interface AlbumSummary {
  browseId: string;
  title: string;
  artist: string;
  year?: string | null;
  artworkUrl?: string | null;
  kind: 'album' | 'single' | 'ep' | 'playlist' | 'mixtape';
  explicit?: boolean;
}

export interface ArtistSummary {
  browseId: string;
  name: string;
  artworkUrl?: string | null;
  subscribers?: string | null;
}

export interface YtPlaylistSummary {
  playlistId: string;
  title: string;
  author?: string | null;
  artworkUrl?: string | null;
  count?: string | null;
}

export type TopResult =
  | { type: 'track'; track: Track }
  | { type: 'album'; album: AlbumSummary }
  | { type: 'artist'; artist: ArtistSummary }
  | { type: 'playlist'; playlist: YtPlaylistSummary };

export interface SearchResults {
  query: string;
  top: TopResult | null;
  songs: Track[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: YtPlaylistSummary[];
  /** plain-YouTube results: mixtapes, fan uploads, live versions */
  youtube: Track[];
  /** an upstream call failed or timed out; refetch soon */
  degraded?: boolean;
  /** Spotify picked the official songs, albums and artists and their order (`songs` is in Spotify's order) */
  spotify?: boolean;
  /** artist display name -> genres, for the artists in these results (missing: unknown) */
  artistGenres?: Record<string, string[]>;
}

/** `/api/me/taste`: the user's listening profile, query-independent. */
export interface TasteProfile {
  /** top 300 artists, weight 0..1, heaviest first */
  artists: { name: string; artistId: string | null; weight: number }[];
  /** top 30 genres, weight 0..1 */
  genres: { name: string; weight: number }[];
  updatedAt: string;
}

/** One of the user's own tracks matching a search: from their library, or a top artist's unreleased song. */
export interface PersonalHit {
  track: Track;
  plays: number;
  liked: boolean;
  origin: 'library' | 'unreleased';
}

/** `/api/search/personal` and `/api/search/unreleased`. */
export interface PersonalSearchResults {
  query: string;
  tracks: PersonalHit[];
}

/** `/api/search/soundcloud`: playable uploads and sets (a set opens at `/ytplaylist/sc:<id>`). */
export interface SoundCloudResults {
  tracks: Track[];
  sets: YtPlaylistSummary[];
}

export interface ArtistPage {
  browseId: string;
  name: string;
  description?: string | null;
  headerUrl?: string | null;
  artworkUrl?: string | null;
  subscribers?: string | null;
  topSongs: Track[];
  albums: AlbumSummary[];
  singles: AlbumSummary[];
  /** unofficial material found via plain YouTube search for the artist */
  fromYoutube: Track[];
  /** fan uploads attributed to this artist, not on streaming; most viewed first */
  unreleased: Track[];
  /** albums users named in Edit Details and linked to this artist (`custom:` ids) */
  customAlbums?: AlbumSummary[];
  /** "Fans might also like" (YT Music artists only; missing on older cached pages) */
  related?: ArtistSummary[];
  /** served from the server's stored copy while it rebuilds the page: ask again shortly */
  stale?: boolean;
}

/** A mixtape not on streaming services (MusicBrainz release group). GET /api/artist/{id}/unofficial */
export interface UnofficialRelease {
  id: string; // MusicBrainz release-group id
  title: string;
  year?: string | null;
  artworkUrl?: string | null;
}

/** GET /api/artist/{id}/unofficial. `degraded`: still loading or retrying, ask again (not "none"). */
export interface UnofficialShelf {
  releases: UnofficialRelease[];
  degraded: boolean;
}

/** GET /api/unofficial/{id}: how to play it. */
/**
 * GET/PUT/DELETE /api/track-overrides/{id}: corrected song details, global for every user.
 * A null field is not overridden. `artistIds[0]` becomes the served Track's `artistId`; `[]` unlinks.
 */
export interface TrackOverride {
  trackId: string;
  edited: boolean;
  title: string | null;
  artist: string | null;
  artistIds: string[] | null;
  album: string | null;
  albumId: string | null;
  explicit: boolean | null;
  /** order inside a custom album */
  trackNumber?: number | null;
  /** served form: `/api/img?u=…` or `/api/img/cover/<file>` */
  artworkUrl?: string | null;
  /** username of the last editor */
  updatedBy: string | null;
  updatedAt: string | null;
  /** the stored track without the override (null when the server never saved it) */
  original: Track | null;
  /** what every response serves now */
  track: Track | null;
}

/** PUT body: only the fields sent change; null or "" clears one. `track` = the client's copy. */
export interface TrackOverrideInput {
  track?: Track;
  title?: string | null;
  artist?: string | null;
  artistIds?: string[] | null;
  album?: string | null;
  /** a picked album (real id); `custom:…` or "" keeps the typed name a custom album */
  albumId?: string | null;
  explicit?: boolean | null;
  trackNumber?: number | null;
  /** an allowed image URL, a proxied `/api/img?u=…` or an uploaded `/api/img/cover/…` */
  artworkUrl?: string | null;
}

/** GET /api/track-overrides/albums: album suggestions for the Edit Details sheet. */
export interface AlbumSuggestion {
  /** `custom:…` for a custom album, `unofficial:<id>` for an unofficial tape */
  albumId: string;
  title: string;
  artist: string;
  artistId?: string | null;
  year?: string | null;
  artworkUrl?: string | null;
  kind: AlbumSummary['kind'];
  source: 'custom' | 'artist' | 'library';
  trackCount?: number | null;
  /** 0 exact, 1 prefix, 2 word prefix, 3 substring, 4 words in any order */
  match: number;
}

/** GET /api/track-overrides/artwork */
export interface ArtworkSuggestion {
  url: string;
  label: string;
  source: 'original' | 'album' | 'spotify' | 'apple' | 'youtube' | 'artist' | 'track' | 'soundcloud' | 'genius';
}

/** /api/track-overrides/album-art/{albumId} */
export interface AlbumOverride {
  albumId: string;
  edited: boolean;
  artworkUrl: string | null;
  originalArtworkUrl: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** GET /api/artist/{id}/unreleased: fan uploads credited to the artist, most viewed first. */
export interface UnreleasedResults {
  tracks: Track[];
  /** an upstream search ran out of time; refetch shortly for late results */
  degraded: boolean;
}

export interface UnofficialTape {
  id: string;
  title: string;
  artist: string;
  year?: string | null;
  artworkUrl?: string | null;
  /** streaming: open /album/{albumBrowseId}; video: open /mixtape/{videoId}; assembled: play `tracks` */
  status: 'streaming' | 'video' | 'assembled' | 'not_found';
  albumBrowseId?: string | null;
  videoId?: string | null;
  tracks: Track[];
  /** track titles from the tracklist that were not found on YouTube */
  missing: string[];
}

export interface AlbumPage {
  browseId: string; // albumId or playlistId
  kind: AlbumSummary['kind'];
  title: string;
  artist: string;
  artistId?: string | null;
  year?: string | null;
  artworkUrl?: string | null;
  description?: string | null;
  trackCount: number;
  duration: number;
  tracks: Track[];
}

export interface LyricLine {
  t: number; // seconds
  text: string;
}

export interface Lyrics {
  synced: LyricLine[] | null;
  plain: string | null;
  source: 'lrclib' | 'lrcmux' | 'netease' | 'ytmusic' | 'genius' | 'azlyrics';
}

/** One person in a credits group, with what they did ("Main artist", "Additional Vocals"). */
export interface Credit {
  name: string;
  roles: string[];
}

/** GET /api/credits: all lists empty when Genius has no confident match. */
export interface SongCredits {
  performers: Credit[];
  writers: Credit[];
  producers: Credit[];
  url: string | null;
}

export interface MixtapeEntry {
  title: string;
  artist?: string | null;
  start: number; // seconds into the parent video
}

export interface Mixtape {
  videoId: string;
  title: string; // cleaned video title
  artist: string; // uploader / detected artist
  artworkUrl?: string | null;
  duration: number;
  source: 'manual' | 'chapters' | 'description' | 'none';
  entries: MixtapeEntry[];
  /** entries expanded into playable segment tracks */
  tracks: Track[];
}

export interface PlaylistSummary {
  id: number;
  name: string;
  trackCount: number;
  coverUrl?: string | null; // custom cover if uploaded
  mosaic: string[]; // up to 4 artwork urls
  updatedAt: string;
}

export interface PlaylistEntry {
  entryId: number;
  position: number;
  addedAt: string;
  track: Track;
}

export interface Playlist extends PlaylistSummary {
  entries: PlaylistEntry[];
  duration: number;
}

export interface HistoryEntry {
  id: number;
  playedAt: string;
  position?: number | null;
  track: Track;
  /** Live plays: the route and name the queue was started from. */
  contextRoute?: string | null;
  contextLabel?: string | null;
}

export interface SpotifyMatch {
  row: number;
  query: { title: string; artist: string; album?: string | null; duration?: number | null; local?: boolean };
  match: Track | null;
  alternatives: Track[];
  confidence: number; // 0..1
  needsReview: boolean; // confidence < 0.7 (< 0.8 for local files)
}

/** A YouTube playlist entry swapped for a better listing; `original` is null when the video was gone. */
export interface ImportChange {
  originalTitle: string;
  original?: Track | null;
  replacement: Track;
}

export interface YoutubeImportReport {
  kept: number; // imported as-is
  upgraded: number; // video swapped for the official YT Music song
  replaced: number; // unavailable video replaced by a search match
  missing: number; // unavailable video with no confident match (left out)
  upgrades: ImportChange[];
  replacements: ImportChange[];
  missingTitles: string[];
}

export interface YoutubeImport extends Playlist {
  report: YoutubeImportReport;
}

/** First and last play timestamps (ISO) of an import. */
export interface ImportRange {
  from: string | null;
  to: string | null;
}

/** POST /api/import/spotify-history */
export interface SpotifyHistoryImport {
  playsImported: number;
  playsSkippedShort: number;
  /** Plays under 30 s that ended in a skip: kept as skips, never counted as streams. */
  skipsAdded: number;
  skippedOther: number;
  duplicates: number;
  tracks: number;
  artists: number;
  range: ImportRange;
}

export interface SpotifyImportPreview {
  name: string; // from CSV filename
  matches: SpotifyMatch[];
}

export interface Share {
  id: number;
  from: User;
  kind: 'track' | 'playlist';
  track?: Track | null;
  playlist?: PlaylistSummary | null;
  message?: string | null;
  createdAt: string;
  seen: boolean;
  /** Recipient: set on sent shares (`/api/shares/sent`), null on inbox rows. */
  to?: User | null;
}

export interface ApiError {
  error: string;
  message: string;
}

// ---- Connect (cross-device playback); see docs/API.md "Connect" ----

export type ConnectRepeat = 'off' | 'all' | 'one';

export interface ConnectContext {
  kind: string;
  label: string;
  route?: string | null;
}

export interface ConnectState {
  /** Bumped on every change; ignore a state older than one already applied. */
  version: number;
  activeDeviceId: string | null;
  track: Track | null;
  /** Present when it changed since the last `state` on this stream (always from GET/transfer). */
  queue?: Track[];
  /** The publisher's queue entry ids, parallel to `queue`; sent with it. Empty from older clients. */
  queueIds?: string[];
  queueRev: number;
  index: number;
  /** Entries right after `index` that are the user's Next Up list. */
  nextUpCount: number;
  /** Tracks left to play on the active device, beyond the queue window too; null from older clients. */
  upcomingTotal: number | null;
  context: ConnectContext | null;
  /** Seconds at `updatedAt` (segment-relative). */
  position: number;
  playing: boolean;
  rate: number;
  shuffle: boolean;
  repeat: ConnectRepeat;
  /** Epoch ms (server clock) when `position` was true. */
  updatedAt: number;
  /** Epoch ms (server clock) when this payload was built. */
  serverTime: number;
}

export interface ConnectDevice {
  id: string;
  name: string;
  /** Has an open event stream. */
  online: boolean;
  isActive: boolean;
  /** Epoch ms. */
  lastSeen: number;
}

export interface ConnectDevices {
  devices: ConnectDevice[];
  activeDeviceId: string | null;
  serverTime: number;
}

/** GET /api/connect/state */
export interface ConnectSnapshot extends ConnectState {
  queue: Track[];
  devices: ConnectDevice[];
}

/** PUT /api/connect/state body */
export interface ConnectPublish {
  deviceId: string;
  /** Strictly increasing per device across reloads: Math.max(Date.now(), lastSeq + 1). */
  seq: number;
  /** Take over from another active device (user started playback here). */
  claim?: boolean;
  track: Track | null;
  /** Omit when unchanged (heartbeats). Max 200. */
  queue?: Track[];
  /** `QueueItem.uid` of each `queue` entry; only together with `queue`. */
  queueIds?: string[];
  index: number;
  nextUpCount?: number;
  upcomingTotal?: number | null;
  context?: ConnectContext | null;
  position: number;
  playing: boolean;
  rate?: number;
  shuffle?: boolean;
  repeat?: ConnectRepeat;
}

export type ConnectRemoteAction = 'play' | 'pause' | 'next' | 'prev' | 'seek';

/** Queue edits a passive device sends; entries are named by `QueueItem.uid`, never by index. */
export type ConnectQueueEdit =
  /** `itemIds` are minted by the sender, so it can undo the add. `next` = Play Next, `end` = Add to Queue. */
  | { action: 'queueAdd'; tracks: Track[]; itemIds: string[]; at: 'next' | 'end' }
  | { action: 'queueRemove'; itemId: string }
  /** `toIndex` is relative to the entry's own section (Next Up, or the rest of the upcoming queue). */
  | { action: 'queueMove'; itemId: string; toIndex: number }
  | { action: 'playQueueItem'; itemId: string }
  | { action: 'clearNextUp' };

export type ConnectCommand =
  | { action: ConnectRemoteAction; position?: number; fromDeviceId: string; serverTime: number }
  | (ConnectQueueEdit & { fromDeviceId: string; serverTime: number })
  | { action: 'transferAway'; fromDeviceId: string; serverTime: number }
  | { action: 'takeOver'; fromDeviceId: string; serverTime: number; state: ConnectState & { queue: Track[] } };

export type ConnectEvent =
  | { type: 'state'; data: ConnectState }
  | { type: 'devices'; data: ConnectDevices }
  | { type: 'command'; data: ConnectCommand }
  /** Server ended this stream for good: close the EventSource; reopen only on visibility/focus. */
  | { type: 'bye'; data: { reason: 'replaced' | 'evicted' } };
