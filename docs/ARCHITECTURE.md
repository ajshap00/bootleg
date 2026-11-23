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
| `config.py` | settings from env (`BOOTLEG_DB`, `BOOTLEG_DATA_DIR`, `BOOTLEG_SECURE_COOKIE`, `BOOTLEG_HOST`, `BOOTLEG_PORT`, `BOOTLEG_FRONTEND_DIST`, `BOOTLEG_WIKI_CONTACT`) | pydantic-settings or plain `os.environ` |
| `db.py` | engine, `get_session` dependency, `init_db()` | SQLite, WAL mode |
| `models.py` | all SQLModel tables | single file, schema owner |
| `schemas.py` | Pydantic response/request models (camelCase aliases) matching `types.ts` | single owner of the wire shapes |
| `auth.py` | password hashing (argon2), sessions, `current_user` / `admin_user` deps, `/api/auth/*`, `/api/users`, `/api/admin/*` router | |
| `youtube_service.py` | **only** module importing `ytmusicapi` / `yt_dlp`. search, artist, album, playlist, track, related, lyrics(ytmusic), stream URL resolve, video info (chapters, description), playlist import fetch | returns `schemas` objects; raises `ExtractionError` |
| `musicbrainz.py` | **only** module calling MusicBrainz: 1 req/1.1 s gate, 503 backoff, `ExternalCache` (SQLite, 7 days) | artist mapping, mixtape release groups with release status, Wikidata id, tracklists |
| `wikipedia.py` | **only** module calling Wikipedia/Wikidata; runs only when `BOOTLEG_WIKI_CONTACT` is set; `ExternalCache` 7 days | mixtape titles from the artist's discography article (cross-reference for unofficial releases) |
| `unofficial_match.py` | pure matching rules for unofficial tapes (full video, per track, official-title filter) | unit tested |
| `unofficial.py` | list + lazy resolve of unofficial tapes (streaming → full video with tracklist → assembled) | routers/unofficial.py |
| `titles.py` | `clean_title`, `detect_labels` | pure, unit tested |
| `mixtape_parse.py` | `parse_timestamps(description, duration) -> list[MixtapeEntry]`, `entries_to_tracks` | pure, unit tested |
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

### Routes

`/` home (recently played, quick picks from history, shares inbox teaser) · `/search` ·
`/artist/:id` · `/album/:id` · `/ytplaylist/:id` · `/playlist/:id` · `/mixtape/:videoId` ·
`/library` (+ `/library/liked`, `/library/albums`, `/library/artists`, `/library/history`) ·
`/stats` · `/import` · `/settings` · `/login`. Now Playing is an overlay, not a route.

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
