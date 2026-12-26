# Bootleg architecture

Companion to `docs/API.md` (wire contract) and `frontend/src/api/types.ts` (shared shapes).
This file fixes module boundaries, state ownership and which files each phase owns, so
parallel builders never edit the same file.

## Shapes considered

- **A. Layered** (backend `routers/ services/ repos/`, frontend `components/ hooks/ pages/`).
  Every feature touches every layer, so parallel builders collide on shared folders and
  barrel files.
- **B. Feature modules on a small core** (chosen). Backend: a core of pure or isolated
  modules (`youtube_service`, `titles`, `mixtape_parse`, `stream`, `db`) plus one router
  file per feature. Frontend: `features/<name>/` folders on top of a shared `ui/` kit,
  `design/` tokens and `api/` client. A builder owns whole folders. Cross-feature
  dependencies go only through `api/`, `ui/`, `design/` and the player store's public actions.

## Backend (`backend/app/`)

| Module | Owns | Notes |
|---|---|---|
| `config.py` | settings from env (`BOOTLEG_DB`, `BOOTLEG_DATA_DIR`, `BOOTLEG_SECURE_COOKIE`, `BOOTLEG_HOST`, `BOOTLEG_PORT`, `BOOTLEG_FRONTEND_DIST`, `BOOTLEG_WIKI_CONTACT`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `LASTFM_API_KEY` (optional: song tags for genre mixes), `BOOTLEG_YTDLP_AUTO_UPDATE`, `BOOTLEG_YTDLP_UPDATE_DELAY`) | pydantic-settings or plain `os.environ` |
| `db.py` | engine, `get_session` dependency, `init_db()` | SQLite, WAL mode |
| `models.py` | all SQLModel tables | single file, schema owner |
| `schemas.py` | Pydantic response/request models (camelCase aliases) matching `types.ts` | single owner of the wire shapes |
| `auth.py` | password hashing (argon2), sessions, `current_user` / `admin_user` deps, `/api/auth/*`, `/api/users`, `/api/admin/*` router | |
| `youtube_service.py` | **only** module importing `ytmusicapi` / `yt_dlp`. search, artist, album, playlist, track, related, lyrics(ytmusic), stream URL resolve, video info (chapters, description), playlist import fetch | returns `schemas` objects; raises `ExtractionError` |
| `musicbrainz.py` | **only** module calling MusicBrainz: 1 req/1.1 s gate (user calls before background ones), 503 backoff, `ExternalCache` (SQLite, 7 days) | artist mapping, mixtape release groups with release status, Wikidata id, tracklists |
| `spotify_catalog.py` | **only** module calling the Spotify Web API (client credentials, `market=US`, 429 backoff, `ExternalCache`) | official albums/tracks, ISRCs; skipped without credentials |
| `itunes.py` | **only** module calling the Apple iTunes Search/Lookup API (token bucket, `ExternalCache`) | catalog fallback |
| `catalog_merge.py` | catalog rows merged into YT album/artist pages; catalog-only album pages | rules unit tested |
| `spotify_search.py` | Spotify-first `/api/search`: Spotify songs/albums/artists paired with the same YT Music search (paired rows keep YT ids), `spotify:<artistId>` -> YT artist | falls back to YT-only results |
| `wikipedia.py` | **only** module calling Wikipedia/Wikidata; runs only when `BOOTLEG_WIKI_CONTACT` is set; `ExternalCache` 7 days | mixtape titles from the artist's discography article (cross-reference for unofficial releases) |
| `unofficial_match.py` | pure matching rules for unofficial tapes (full video, per track, official-title filter) | unit tested |
| `unofficial.py` | list + lazy resolve of unofficial tapes (streaming → full video with tracklist → assembled) | routers/unofficial.py |
| `unofficial_warm.py` | daily background warm-up of the unofficial shelf's sources for the top 50 saved / played / liked artists | main.py (lifespan) |
| `overrides.py` | track overrides (corrected details, global): in-memory table, `apply_overrides` for any response model, stored-JSON patch for stats plus album artwork overrides and derived `custom:` album ids | `routers/track_overrides.py` serves GET/PUT/PATCH/DELETE, album/artwork suggestions, artwork upload |
| `custom_albums.py` | custom albums: songs grouped by (primary artist, album name) from overrides; album page and artist shelf | `routers/catalog.py` (`/api/album/custom:…`, `ArtistPage.customAlbums`) |
| `album_suggest.py`, `artwork_suggest.py` | Edit Details suggestions: album ranking + library query; artwork sources (cached catalogs, YT thumbnail URLs) and artwork URL validation | `routers/track_overrides.py` |
| `titles.py` | `clean_title`, `detect_labels` | pure, unit tested |
| `mixtape_parse.py` | `parse_timestamps(description, duration) -> list[MixtapeEntry]`, `entries_to_tracks` | pure, unit tested |
| `soundcloud_service.py` | **only** module calling SoundCloud (api-v2 + media CDN): client_id, search tracks/sets, set hydration, playability filter, mapping to `Track` (`sc:<id>`), stream signing, HLS plan (m3u8 + segment sizes) | returns `schemas` objects; raises `SoundCloudError` (an `ExtractionError`) |
| `sc_stream.py` | SoundCloud HLS → one cached, seekable file under `<data>/sc-cache/`: init rewrite (duration, single `sidx`), on-demand segment fetch + background fill, Range serving, LRU 2 GB | called by `stream.py` for `sc:` ids |
| `stream.py` | URL cache with expiry, Range relay, `/api/stream/*`, `/api/img*` router | httpx.AsyncClient on app lifespan |
| `lyrics.py` | LRCLIB client + fallback to youtube_service | |
| `routers/catalog.py` | search, suggest, artist, album, ytplaylist, track, related, lyrics | TTL cache helper lives in `cache.py` |
| `routers/library.py` | likes, saved albums/artists | |
| `routers/playlists.py` | playlist CRUD, covers | |
| `routers/history.py` | history, resume, stats | |
| `routers/mixtape.py` | mixtape GET/PUT/DELETE | |
| `routers/imports.py` | YouTube + Spotify CSV import | |
| `routers/shares.py` | shares | |
| `main.py` | app factory, lifespan, error handlers, router include, SPA static serving | |
| `manage.py` | CLI: `adduser`, `update-ytdlp` | |
| `tests/` | pytest: titles, mixtape_parse, stream range (mock upstream), auth, playlists | |

## Frontend (`frontend/src/`)

```
main.tsx, App.tsx            app bootstrap, providers, router
design/tokens.ts             colors, spacing, radii, type scale, springs, durations (single source)
design/tokens.css            CSS variables generated from / mirroring tokens.ts; Tailwind theme reads these
design/motion.ts             shared spring presets, reduced-motion helpers, page transition variants
api/types.ts                 shared shapes (contract)
api/client.ts                fetch wrapper, ApiError, 401 → login redirect
api/queries.ts               TanStack Query keys + hooks for every GET (one place)
api/mutations.ts             optimistic mutations (like, playlist edits, queue-independent)
ui/                          stateless kit: Button, IconButton, Pressable, Artwork (fade-in,
                             reserved aspect), Skeleton*, Sheet, ContextMenu, Toast host,
                             SwipeRow, VirtualList, CollapsingHeader, LabelChip, Icons
layout/                      AppShell, Sidebar (desktop), TabBar (mobile), PageTransition,
                             RightPanel, scroll restoration
player/
  store.ts                   Zustand: queue, context, nextUp, index, shuffle, repeat,
                             volume, autoplay, crossfade, desired isPlaying. ALL playback
                             commands are actions here (play(tracks, i, context), next,
                             prev, seek, playNext, addToQueue, reorder, remove…)
  progress.ts                tiny separate store: position, duration, buffered (high-freq,
                             subscribed only by progress UI)
  engine.ts                  singleton owning the one <audio> element (+ desktop crossfade
                             element). Subscribes to store, performs effects, segment logic,
                             synchronous ended→swap, prefetch /prepare, error→skip+toast,
                             history + resume reporting
  mediaSession.ts            Media Session metadata/handlers/positionState
  color.ts                   dominant color extraction from artwork, cached per url
  MiniPlayer.tsx, PlayerBar.tsx (desktop), NowPlaying.tsx (full screen, swipe dismiss),
  Queue.tsx, Scrubber.tsx, VolumeControl.tsx
features/
  search/                    Search page, search-as-you-type, recent searches, result groups
  artist/                    Artist page
  album/                     Album + YT playlist page (shared AlbumView)
  library/                   Library, liked songs, saved albums/artists, recently played
  playlists/                 Playlist page, picker sheet, create/rename/cover/reorder
  auth/                      Login page, session gate
  mixtape/                   Mixtape page + tracklist editor
  lyrics/                    Synced lyrics panel (used by NowPlaying + RightPanel)
  settings/                  Settings (crossfade, autoplay, sleep timer, account, admin)
  palette/                   Cmd/Ctrl+K command palette, shortcuts, ? cheat sheet
  imports/                   YouTube URL + Spotify CSV import with review screen
  stats/                     History + stats views
  shares/                    Share sheet + inbox
  tracks/                    TrackRow, TrackList, track context menu / swipe actions
                             (shared by every list; uses player actions + mutations)
  downloads/                 offline downloads: store (index), manager (queue, caches),
                             DownloadButton, DownloadsPage (/library/downloads)
api/connectivity.ts          offline flag: navigator.onLine + whether the server answered
sw/ (frontend/sw, not src)   service worker source: sw.js + range.js (pure, node-tested)
```

### State ownership (one owner each)

- Playback intent (queue, current index, shuffle, repeat, volume, desired playing):
  `player/store.ts`. UI never touches the `<audio>` element.
- Actual media state (position, duration, buffering, real playing/paused): written only by
  `engine.ts` into `progress.ts` / store status fields.
- Server data: TanStack Query cache. Optimistic writes only through `api/mutations.ts`.
- Liked state: the `like-ids` query (a `Set`), toggled optimistically.
- Route + scroll: React Router plus `layout/` scroll restoration keyed by location.
- Settings (crossfade, autoplay, recent searches): Zustand `persist` (localStorage), inside
  the store that uses them.

### Offline and downloads

The service worker is hand-written (`frontend/sw/sw.js`, `frontend/sw/range.js`). The
`bootleg-sw` plugin in `vite.config.ts` concatenates them, prepends the build's file list
(`PRECACHE`) and a `VERSION` hash, and emits `dist/sw.js`. `main.tsx` registers it only in
production builds in a secure context (HTTPS via Tailscale serve, or localhost); the dev
server never has one. Over plain HTTP the app works as before, without offline support.

| Cache | Written by | Contents | SW behavior |
|---|---|---|---|
| `bootleg-shell-<VERSION>` | SW install | `index.html`, every built asset (lazy chunks too), icons, manifest | navigations: network first, cached `index.html` when offline, server down (proxy 502-504) or after 4 s; assets: cache first. Old versions deleted on activate. |
| `bootleg-audio-v1` | download manager | key `/api/stream/<videoId>`, whole body (200, no Range) | downloaded: answered from the cached Blob with Range slicing (206, `Content-Range`, `Accept-Ranges`, `Content-Length`, stored `Content-Type`; Safari's `bytes=0-1` probe works). Not downloaded: the SW does not touch the request (it keeps an in-memory set of cached paths, refreshed by a `downloads-changed` message). |
| `bootleg-img-v1` | download manager | `/api/img…` URLs of downloaded collections and their tracks | cache first, else network |
| `bootleg-data-v1` | download manager + SW | collection JSON (`/api/album/…`, `/api/ytplaylist/…`, `/api/playlists/<id>`, `/api/mixtape/…`, `/api/unofficial/…`), `/api/auth/me`, `/api/library/like-ids` | every API GET is network first; entries already cached (plus the two shell reads) are refreshed on success; when the network fails, a proxy answers 502-504, or 4 s pass, the cached copy is returned with `X-Bootleg-Offline: 1`; nothing cached gives a 503 JSON `offline` error. Logout deletes the shell reads. |

After one request finds the server unreachable (network error, proxy 502-504 or the 4 s timeout), the SW answers navigations and cached JSON from cache at once for 30 s, still fetching in the background, so a hanging server costs one 4 s wait, not one per request.

The audio, image and data caches have fixed names so a deploy never wipes downloads.

Download manager (`features/downloads/`): the index (collections and per-track status, by
`videoId`) is a Zustand store persisted in localStorage (`bootleg-downloads`); the files live
in Cache Storage. A download stores the collection JSON, then fetches each distinct
`videoId` (mixtape segments share their parent) with 2 in flight, verifies the stored size
against `Content-Length`, retries twice, waits for `online` when the device drops, and stops
everything on `QuotaExceededError` (toast, collections marked failed). Audio and artwork are
deleted only when no remaining collection lists them. At start-up the index is reconciled
with the audio cache (evicted files are fetched again, orphans deleted) and unfinished
downloads resume. `navigator.storage.persist()` is requested on the first download.

Offline mode: `api/connectivity.ts` is offline when `navigator.onLine` is false or the last
API request did not reach the server (network error, SW-marked cached answer, or a non-JSON
502-504 from the proxy). TanStack Query runs with `networkMode: 'always'` so queries still
reach the SW. Offline, the Library shows only downloads, Search shows an offline state, and
the manager's player-store subscription skips (or pauses on) tracks that are not downloaded,
with a toast, before the engine's own failure path runs.

### Routes

`/` home (recently played, quick picks from history, shares inbox teaser) · `/search` ·
`/artist/:id` · `/album/:id` · `/ytplaylist/:id` · `/playlist/:id` · `/mixtape/:videoId` ·
`/library` (+ `/library/liked`, `/library/albums`, `/library/artists`, `/library/history`, `/library/downloads`) ·
`/stats` · `/import` · `/settings` · `/login`. Now Playing is an overlay, not a route.
`/overlay` (stream overlay, `docs/OVERLAY.md`) is a second Vite entry (`overlay.html`,
`src/overlay/`), not a router route: no app shell, login redirect or service worker.

### Shared-element transitions

Shared-element artwork morphs (cards to detail pages, mini player to Now Playing) were removed by owner decision (2026-11-22). Only UI indicator `layoutId`s remain: `sidebar-active`, `stats-range-pill`, `right-panel-tab`, `tab-indicator`.

## Phase ownership (parallel builders must stay inside their files)

| Phase | Builders (parallel) and owned paths |
|---|---|
| 1 Backend foundation | B1: `backend/` (whole backend incl. all routers — the backend is one coherent owner; frontend never touches it) |
| 2 Shell + design | F1: `frontend/` scaffold, `design/`, `ui/`, `layout/`, `api/client.ts`, `App.tsx`, PWA files. Runs alongside B1. |
| 3 Player | F2: `player/` + `features/tracks/` (minimal TrackRow) |
| 4 Catalog pages | parallel: `features/search/` · `features/artist/` + `features/album/` · `api/queries.ts` owned by phase lead (written first) |
| 5 Library/auth | parallel: `features/auth/` + `features/library/` · `features/playlists/` · `api/mutations.ts` written first |
| 6 Mixtape | `features/mixtape/` |
| 7 QoL | parallel: `features/lyrics/` · `features/palette/` + `features/settings/` (sleep timer UI) · `features/imports/` + `features/stats/` + `features/shares/` |
| 8 Polish | reviewer-driven fixes, any file, serialized |

Rule: a builder that needs a change in a file it does not own reports it instead of editing.
The phase lead applies cross-cutting edits (router table in `App.tsx`, nav links, query hooks).

## Accepted deviations

- `art-ytplaylist-<id>` used for YouTube playlists/albums-as-playlists instead of `art-playlist-<id>` (that name is reserved for local playlists). Accepted by lead (workflow).
- Artist avatar (`art-artist-<browseId>`) lives in the artist hero and is also applied to the search Top result card. Accepted by lead (workflow).
- `features/cards/` (AlbumCard, ArtistCard, PlaylistCard, Shelf) and `features/home/` (HomePage) exist as feature folders that the sketch did not list; cards are shared by Home, Search and Library. Accepted by lead.
- Player queue, current track, shuffle/repeat, volume and settings are persisted (Zustand `persist`, localStorage key `bootleg-player`) so a reload restores the mini player. Logout calls `resetSession()`, clears recent searches and the resume position, so the next user starts empty. Accepted by lead.
- `prepareStream(videoId)` (player/engine.ts) is called on `pointerdown` of a track row, so the server resolves the stream URL while the finger is still down; tap-to-audio is about 1 s cold instead of 5-15 s. Accepted by lead.
- Streaming fetches upstream audio in bounded 4 MB pieces (`UPSTREAM_SPAN` in `backend/app/stream.py`) relayed as one continuous body, instead of one open-ended upstream request, to avoid YouTube throttling. Accepted by lead.
- The client is visionOS-first (glass surfaces, spring motion, large radii) rather than a neutral kit, and the `window.__bootleg` hook exists only in the Vite dev build (not in production). Accepted by lead.
- The command palette owns all keyboard shortcuts (`features/palette/shortcuts.ts`); no other component registers global key handlers. Accepted by lead.
