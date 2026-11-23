# Bootleg API contract

Source of truth for backend and frontend. Shared TypeScript shapes live in
`frontend/src/api/types.ts`; backend Pydantic response models must serialize to
exactly those shapes (camelCase JSON keys).

## Ground rules

- All endpoints are under `/api`. In production FastAPI also serves `frontend/dist`
  at `/` (SPA fallback to `index.html` for non-`/api` paths). In dev, Vite proxies
  `/api` to `http://127.0.0.1:8000`. Same origin always, so the `<audio>` element and
  `<img>` tags send the session cookie.
- Auth: cookie `bootleg_session` (random token, stored hashed in `sessions` table),
  `HttpOnly`, `SameSite=Lax`, `Max-Age` 1 year, `Secure` only when env
  `BOOTLEG_SECURE_COOKIE=1`. Every endpoint except `POST /api/auth/login` and
  `GET /api/health` requires a session (401 otherwise). `/api/stream` and `/api/img`
  also require it.
- Errors: JSON `{"error": "<code>", "message": "<human text>"}` with a proper status.
  Extraction failures use code `extraction_failed` (status 502) and the message
  mentions `pip install -U yt-dlp`.
- Durations and positions are seconds (float allowed). Timestamps are ISO 8601 UTC.
- All artwork URLs returned by the API are already rewritten to
  `/api/img?u=<urlencoded original>` so the frontend can read pixels (dynamic color)
  without CORS problems. Pick the largest available thumbnail (≥ 544px when possible).

## Track identity

`Track.id` is the stable key used everywhere (likes, playlists, history, resume):
- normal track: `id = videoId`
- mixtape segment: `id = "<parentVideoId>@<segmentStart as integer seconds>"`,
  `videoId = parentVideoId`, `segmentStart`/`segmentEnd` set.

When a client sends a Track to the backend (like, add to playlist, history), it sends
the full Track object; the backend upserts it into the `tracks` table by `id`.

## YouTube access

Only `backend/app/youtube_service.py` imports `ytmusicapi` or `yt_dlp`.
yt-dlp options: `format: "bestaudio[ext=m4a]/bestaudio"` (m4a/AAC for Safari),
`js_runtimes: {"node": {}}`, requires the `yt-dlp-ejs` package and Node.js on PATH.
Blocking calls run in a threadpool (`run_in_threadpool` / `anyio.to_thread`).

## Endpoints

### Health / auth / users
| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/health | – | `{ok: true, ytdlpVersion}` |
| POST | /api/auth/login | `{username, password}` | `User` + sets cookie |
| POST | /api/auth/logout | – | `{ok: true}` clears cookie |
| GET | /api/auth/me | – | `User` |
| GET | /api/users | – | `User[]` (all users, for sharing) |
| POST | /api/admin/users | `{username, password}` | `User` (admin only) |
| POST | /api/admin/update-ytdlp | – | `{ok, before, after, output}` (admin only; runs `pip install -U yt-dlp yt-dlp-ejs` in the current interpreter) |

First user created is admin. CLI: `python -m app.manage adduser <name> [--admin]`
(prompts for password), `python -m app.manage update-ytdlp`.

### Catalog
| Method | Path | Response |
|---|---|---|
| GET | /api/search?q= | `SearchResults` |
| GET | /api/search/youtube?q= | `Track[]` (plain-YouTube yt-dlp results; `[]` when that search fails) |
| GET | /api/search/suggest?q= | `string[]` |
| GET | /api/artist/{browseId} | `ArtistPage` |
| GET | /api/album/{browseId} | `AlbumPage` |
| GET | /api/ytplaylist/{playlistId} | `AlbumPage` (kind `"playlist"`) |
| GET | /api/track/{videoId} | `Track` |
| GET | /api/related/{videoId} | `Track[]` (YT Music watch playlist minus the seed; for autoplay) |
| GET | /api/lyrics?videoId=&title=&artist=&duration= | `Lyrics` (LRCLIB `/api/get` → LRCLIB `/api/search` (cleaned title, ±3 s duration); if no synced result yet, Lrcmux, NetEase and ytmusicapi lyrics run concurrently (6 s each, 8 s total) and the first synced one in that order wins, else the first plain one (LRCLIB first); only if nothing found: Genius (strict artist+title match) → AZLyrics (last resort, 6 h backoff after 403/429) → else 404. Lrcmux/NetEase are adapted from Lyrica, see `backend/app/lyrics_providers/LICENSE-LYRICA`; `source` is `lrclib`/`lrcmux`/`netease`/`ytmusic`/`genius`/`azlyrics`) |

Search runs YT Music (`ytmusicapi.search`: mixed, `songs`, `albums`, `artists`, `videos`
filters) concurrently; plain YouTube (`yt-dlp` `ytsearch20:`) is the separate `/api/search/youtube`.
- `albums`/`artists` = mixed results first, then the filtered searches, deduped by browseId.
  The Top-result artist card carries its id only in `artists[0].id`.
- `top`: YT Music's top result, except when the query normalizes equal to `artists[0].name`
  and YT's top is not itself an exact title match: then that artist.
- `youtube` = YT Music `videos` results, excluding videoIds in `songs`. Loose-song promotion: when `top` is null or a track whose
  normalized title is not contained in the normalized query, and the normalized title of
  `youtube[0]` is contained in the normalized query, `top` becomes that track.
Cache search, artist, album responses in memory for 10 minutes (degraded searches 30 s, see below). The artist page fetches the
full album/singles lists (`get_artist_albums`) rather than the first ~10.

### Speed contract (2026-11-22)
- `GET /api/search?q=` answers from YT Music only (mixed, songs, albums, artists, videos), each
  call time-boxed to 4 s; a call that fails or times out yields an empty section. `youtube` holds
  the YT Music `videos` results (attributed cache-only). Fully successful responses are cached
  10 min; responses with any failed/timed-out call are cached 30 s only.
- `GET /api/search/youtube?q=` → `Track[]`: the plain-YouTube (yt-dlp) results, time-boxed 6 s,
  attributed cache-only, cached like above. The client loads it after `/api/search` renders,
  shows its own skeleton, and drops videoIds already shown in `songs`/`youtube`.
- Stream resolve: the fast `visionos` client is time-boxed to 3 s, then the default clients run.
  Resolved stream URLs are also stored in `ExternalCache` until 5 min before expiry, so they
  survive restarts.
- Client prefetch of upcoming tracks starts only after the current track fires `playing`.
- Responses are gzip-compressed except `/api/stream/*` and `/api/img*`.
- Lyrics for the current track are prefetched when it starts.

### Artist attribution for fan uploads (`backend/app/attribution.py`)
Plain-YouTube tracks (fan uploads, leaks) are credited to the real artist when evidence allows.
- Candidates, in order: the primary artist of a `"Artist - Title"` split (feat./ft./&/x/, removed);
  a leading known artist name in the title (`"Lil Wayne Unreleased Song"`); `"by X"`; description
  lines like `Artist: X`; hashtags (`#lilwayne`); the channel name only when it is an artist
  channel (`- Topic`, `VEVO`, or YT Music artist).
- Each candidate is confirmed with a YT Music `artists` search: exact normalized name match → the
  track gets `artist` = canonical name and `artistId` = that browseId. Lookups are cached in
  `ExternalCache` for 30 days (misses too), 4 concurrent, and skipped when YT Music errors.
- Applied to: search `youtube` results, artist page `fromYoutube` + `unreleased`, assembled
  unofficial tapes, and tracks recorded to history/likes when they lack `artistId`.
- Artist page `unreleased`: YT Music `videos` search + yt-dlp search for `"<artist> unreleased"`
  and `"<artist> leak"`, keep tracks attributed to this artist (artistId match), drop videoIds in
  `topSongs` and official (`ytmusic`) tracks, dedupe by cleaned title (keep most viewed), sort by
  `views` desc, max 25. Either source failing is tolerated.
- Stats: `topArtists` group by `artistId` when present, else by normalized primary artist
  (feat. removed); the label is the most common display name; `artistId` included when known.

### Unofficial releases (mixtapes not on streaming)
| Method | Path | Response |
|---|---|---|
| GET | /api/artist/{browseId}/unofficial | `UnofficialRelease[]` (empty when the artist cannot be mapped) |
| GET | /api/unofficial/{releaseGroupId} | `UnofficialTape` |

Sources are MusicBrainz (`backend/app/musicbrainz.py`, the only module that calls it) and,
when `BOOTLEG_WIKI_CONTACT` is set, Wikipedia/Wikidata (`backend/app/wikipedia.py`, the only
module that calls them).
- Process-wide gate at 1 request / 1.1 s, retry 503 with backoff, generic User-Agent
  `Bootleg/1.0 ( self-hosted )` with no personal data.
- Persistent cache in SQLite table `ExternalCache(key, value_json, fetched_at)`. TTL 7 days,
  empty results included.
- Artist mapping: MusicBrainz artist search by name. Accept only an exact normalized name
  match with score >= 90, and only when no other candidate also matches exactly at >= 90
  (ambiguous names return `[]`).
- List: browse `release?artist=<mbid>&type=mixtape/street&inc=release-groups` (paged) and
  group the releases by release group, keeping each release's status (Official, Promotion,
  Withdrawn, Bootleg, or none). Cache key `mb:mixtapes:v2:<mbid>`.
- Which groups are real (pure rules in `unofficial_match.py`):
  - With a Wikipedia mixtape list: keep a group only when its title matches a listed title
    and it is not Bootleg-only. Groups with no status are allowed (old tapes often lack one).
  - Without a list (no Wikipedia article, no mixtape section, `BOOTLEG_WIKI_CONTACT` unset,
    or Wikipedia unreachable): keep a group only when at least one release is Official,
    Promotion or Withdrawn.
  - Title matching: normalized (accents, punctuation, `&`, spacing), `Volume`/`Vol.`,
    `Part`/`Pt.`, number words; the words `the`, `a`, `mixtape`, `tape`, `EP`, `LP` are
    ignored; a missing trailing `Vol. 1`/`Pt. 1`/`1` and a digit-free `(subtitle)` are allowed.
- Wikipedia list: MusicBrainz artist URL relation `wikidata` -> Wikidata `P358`
  (discography) items -> their English article (production discographies skipped), else
  the artist article. Parse its wikitext (`action=parse&prop=wikitext&redirects=1`). The page
  has a list only when a heading containing "mixtape" holds at least one title. Titles are
  the italic row headers of tables and italic bullet items in sections whose heading contains
  mixtape, EP, extended play, compilation or album. When the page has no list, follow one
  `{{Main|... discography}}` hatnote (e.g. "Drake discography" redirects to the artist article,
  which points to "Drake albums discography"). Cache key `wiki:mixtapes:v1:<wikidata id>`,
  7 days, "no list" included; failures are not cached. Wikipedia titles with no MusicBrainz
  group are not shown (playing a tape needs a release-group id).
- Wikimedia refuses API clients whose User-Agent has no contact, so Wikipedia lookups run only
  when the owner sets `BOOTLEG_WIKI_CONTACT` (a URL or e-mail); the User-Agent is then
  `Bootleg/1.0 (self-hosted; <contact>)`.
- Then drop primary type `Single`. Drop titles matching the artist's official albums/singles
  after normalization and stripping `(Deluxe…)`, `(Remastered…)`-style suffixes. Dedupe by
  normalized title (a group with an Official/Promotion/Withdrawn release wins). Newest first.
- `artworkUrl` = `/api/img?u=https://coverartarchive.org/release-group/<id>/front-250`.
  The image proxy also allows `coverartarchive.org` and `archive.org` subdomains and follows
  up to 3 redirects, re-checking the allowlist at every hop. A 404 cover returns 404 and the
  client shows its artwork fallback.

Resolve (`/api/unofficial/{id}`, cached 7 days in `ExternalCache`):
1. YT Music `albums` search `"<artist> <title>"`; an exact normalized title + artist match means
   it is on streaming: `status: "streaming"`, `albumBrowseId`.
2. Full video (`yt-dlp` search `"<artist> <title> full mixtape"` and `"<artist> <title> mixtape"`).
   Accept rule in `backend/app/unofficial_match.py` (pure, unit tested):
   - Every word of the normalized tape title appears in the video title. Normalize:
     two→2, part→pt, volume→vol, dotted acronyms (`K.I.D.S.`→kids); drop the/a/of/to/and.
   - Artist in title or channel.
   - Reject a small number right after the title (a sequel) and "trilogy".
   - Reject review, reaction, snippet, type beat, instrumental, 432hz, slowed, sped up,
     reverb, nightcore, 8d, chopped.
   - Duration 0.6–1.6× the MusicBrainz total, or >= 20 min when the total is unknown.
     Pick the closest length.
   - The video counts only if mixtape detection finds a tracklist (chapters or description).
     Then `status: "video"`, `videoId`. Otherwise fall through to step 3.
3. Assembled: MusicBrainz tracklist (the release in the group with the most tracks). Per
   track, `yt-dlp` search `"<artist> <track>"`, then YT Music `videos` filter. 3 concurrent;
   retry once on 0 results. A source that errors (YouTube 403 throttling) is skipped for the
   rest of the tape. Results touched by any lookup error are returned but not cached. Accept rule:
   - The cleaned track title is contained in the video title. Artist in title or channel.
   - Length within ±15% or ±20 s when known; generic titles (Intro, Outro, Skit,
     ≤3 characters) need ±10%.
   - Same reject words as step 2.
   Matched tracks go in `tracks` (plain videoId identity); unmatched titles go in `missing`.
   `status: "assembled"`, or `"not_found"` when nothing matched.

### Stream + images
| Method | Path | Notes |
|---|---|---|
| GET/HEAD | /api/stream/{videoId} | Relays audio. Full `Range` support: forwards the client's Range upstream, returns 206 with `Content-Range`, `Content-Length`, `Accept-Ranges: bytes`, correct `Content-Type` (`audio/mp4` for m4a). No Range: 200 with full length. Must answer Safari's `bytes=0-1` probe correctly. Resolved URLs cached in memory until `expire` query param minus 5 min; on upstream 403/410 re-resolve once and retry. Stream with an `httpx.AsyncClient`, chunked, close upstream when the client disconnects. |
| POST | /api/stream/{videoId}/prepare | Resolves and caches the URL ahead of time. `{ok: true}` |
| GET | /api/img?u= | Proxies artwork. Allow only hosts ending in `ytimg.com`, `googleusercontent.com`, `ggpht.com`, `coverartarchive.org`, `archive.org` (redirects followed, max 3, allowlist re-checked per hop). Sets `Cache-Control: public, max-age=604800`. Also serves uploaded playlist covers via `/api/img/cover/{file}`. |

### Mixtape mode
| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/mixtape/{videoId} | – | `Mixtape` |
| PUT | /api/mixtape/{videoId} | `{entries: MixtapeEntry[]}` | `Mixtape` (source `"manual"`, saved per instance, shared by all users) |
| DELETE | /api/mixtape/{videoId} | – | `Mixtape` (drops manual edit, re-detects) |

Detection order: saved manual edit, yt-dlp `chapters`, description timestamps
(`0:00 Intro`, `03:45 - Track Name`, `1. Track Name 0:00`, `[1:02:03] Name`, `Name (4:10)`),
else `source: "none"` with an empty tracklist. Segment end = next start, last = video
duration. Ignore parse results with fewer than 2 entries or non-increasing starts.
Entry titles go through the same title cleaner; `"Artist - Title"` splits into artist/title.

### Library (per user)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/library/likes | – | `Track[]` (newest first) |
| PUT | /api/library/likes | `Track` | `{ok}` |
| DELETE | /api/library/likes/{trackId} | – | `{ok}` |
| GET | /api/library/like-ids | – | `string[]` (all liked track ids, for fast heart state) |
| GET | /api/library/albums | – | `AlbumSummary[]` |
| PUT | /api/library/albums | `AlbumSummary` | `{ok}` |
| DELETE | /api/library/albums/{browseId} | – | `{ok}` |
| GET | /api/library/artists | – | `ArtistSummary[]` |
| PUT | /api/library/artists | `ArtistSummary` | `{ok}` |
| DELETE | /api/library/artists/{browseId} | – | `{ok}` |

### Playlists (per user)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/playlists | – | `PlaylistSummary[]` |
| POST | /api/playlists | `{name, tracks?: Track[]}` | `Playlist` |
| GET | /api/playlists/{id} | – | `Playlist` |
| PATCH | /api/playlists/{id} | `{name?}` | `Playlist` |
| DELETE | /api/playlists/{id} | – | `{ok}` |
| POST | /api/playlists/{id}/tracks | `{tracks: Track[], position?: number}` | `Playlist` |
| DELETE | /api/playlists/{id}/tracks/{entryId} | – | `Playlist` |
| PUT | /api/playlists/{id}/order | `{entryIds: number[]}` | `Playlist` |
| POST | /api/playlists/{id}/cover | multipart `file` (jpg/png/webp ≤ 5 MB) | `Playlist` |
| DELETE | /api/playlists/{id}/cover | – | `Playlist` (back to mosaic) |

`PlaylistSummary.mosaic` = artwork of the first 4 distinct-artwork tracks.

### History, resume, stats
| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/history | `{track: Track, position?: number}` | `{ok}` (client posts once a track has played ≥ 30 s or ended) |
| GET | /api/history?limit=100 | – | `HistoryEntry[]` (newest first) |
| GET | /api/resume/{trackId} | – | `{position: number \| null}` |
| PUT | /api/resume/{trackId} | `{position}` | `{ok}` (client sends for tracks > 600 s, every 10 s and on pause; position 0 clears) |
| GET | /api/stats?days=30 | – | `Stats` |

### Imports
| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/import/youtube | `{url}` (YT or YT Music playlist URL) | `YoutubeImport` (the created `Playlist` plus `report`) |
| POST | /api/import/spotify | multipart `file` (Exportify CSV) | `SpotifyImportPreview` |
| POST | /api/import/spotify/commit | `{name, tracks: Track[]}` | `Playlist` |

Local files: Exportify rows whose Track URI is `spotify:local:<artist>:<album>:<title>:<seconds>`
(URL-encoded, `+` = space) are parsed from the URI when CSV columns are blank, file-name noise (track
number, extension) is removed, and "Artist - Title" is split when the artist is blank. They skip the ISRC
step and search YT Music videos, then plain YouTube, then YT Music songs; leak/unreleased/snippet/remix words
in the source are not penalized, UGC uploads are accepted, an artist must show in the title or channel, and
type-beat/reaction videos are rejected. `SpotifyMatch.query.local` is `true` for these rows and
`needsReview` is set below confidence 0.8 (0.7 for other rows). A row with no usable title returns no match.

Matching (`backend/app/spotify_match.py` scores, `routers/imports.py` runs the cascade). Each
source song goes through these searches in order and stops at the first one whose best candidate
scores ≥ 0.85: (a) the ISRC (Spotify rows that have one; a hit counts only when title, artist and
length agree), (b) YT Music songs `"<clean title> <primary artist> <featured artists>"`, (c) songs
with all credited artists (or the title alone for a single artist), (d) YT Music videos, (e) plain
YouTube via yt-dlp (failures such as 403 are tolerated). A failed or empty songs search is retried
once after 1 s. Candidates from every strategy that ran are ranked together; the best is the
match and the next four are `alternatives`.

Scoring 0–1: title similarity on cleaned titles (" - 2011 Remaster", "(Remastered)", "- Radio Edit",
"(feat. X)", "(with X)" removed; accents stripped, non-Latin letters kept; alternate-language halves
such as "紅蓮華 - Gurenge" also compared) 0.5, artist 0.3 (any credited artist appearing as whole words
in the source credits, featured artists included; Exportify separates artists with a bare ",", so
"Tyler, The Creator" stays one name), duration 0.2 (±3 s full, ±10 s 0.7, falling to 0.2 at 30 s,
> 30 s also ×0.6). Penalties: live/remix/sped up/slowed/cover/karaoke/instrumental/acoustic/demo
versions the source title does not have ×0.65, a source version missing from the candidate ×0.8,
cover-act artists ×0.6, UGC uploads ×0.95. A title similarity under 0.8 caps the score at
0.3 + 0.6 × similarity; an artist mismatch caps it at 0.65. Same album +0.05. `confidence < 0.7` means
it needs review. Results are cached in `ExternalCache` for 30 days (key: mode, normalized title,
artist, 5 s duration bucket, ISRC); "no match" and results after a failed search are not cached. At most 4 rows run at once.

YouTube imports fetch the whole playlist (no length cap) and keep its order:
- YT Music songs (`MUSIC_VIDEO_TYPE_ATV`) and items whose title marks their own version (live,
  remix, sped up, slowed, cover, mixtape, leak, ...) are kept as-is without a search.
- Other videos (official music videos, lyric videos, uploads) run the songs strategies (b)-(c). The
  video becomes the official song when title and artist agree and the lengths are within ±5 s, or
  the video is up to 90 s longer (intro/outro) with a near-exact title. Otherwise it is kept.
- Unavailable entries (no `videoId` / `isAvailable: false`; YT Music still returns their title and
  uploader) run the full cascade; a match with confidence ≥ 0.7 replaces them, else they are missing.
- A failed search keeps the original video (or counts the entry as missing); it never fails the import.

`YoutubeImport.report`: `{kept, upgraded, replaced, missing, upgrades: ImportChange[],
replacements: ImportChange[], missingTitles: string[]}`, where
`ImportChange = {originalTitle, original: Track | null, replacement: Track}`.

### Sharing
| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/shares | `{toUserId, kind: "track" \| "playlist", track?: Track, playlistId?: number, message?}` | `Share` |
| GET | /api/shares | – | `Share[]` (inbox, newest first) |
| POST | /api/shares/{id}/seen | – | `{ok}` |

A shared playlist is copied into the recipient's playlists when they open it via
`POST /api/shares/{id}/accept` → `Playlist`.

## Title cleaning and labels (`backend/app/titles.py`, pure functions, unit tested)

`clean_title(raw, channel) -> (title, artist)`: strip `[Official Video]`, `(Official Music Video)`,
`(Official Audio)`, `(Lyrics)`, `(Lyric Video)`, `HD`, `HQ`, `4K`, `(Visualizer)`, `| ...` trailers,
emoji clutter, repeated whitespace; split `"Artist - Title"` / `"Artist – Title"`; strip
` - Topic` and `VEVO` from channel names; keep `feat.` credits in the title.

`detect_labels(title, channel, description, duration, is_ytmusic_song) -> Label[]`:
`official` (YT Music song/album track, VEVO or `- Topic` channel, "official" in title),
`mixtape` ("mixtape" / "full tape" or duration > 20 min with tracklist),
`live`, `remix`, `sped_up`, `slowed` ("slowed", "reverb"), `fan_made` ("fan made", "unreleased edit", "AI"),
`leak` ("leak", "unreleased", "snippet", "CDQ"). Word-boundary regexes, case-insensitive.

## Player and platform decisions

- One persistent `<audio>` element owns playback (iOS lock-screen requirement). In
  `ended`, swap `src` and call `play()` synchronously. Next one or two tracks are
  `POST /prepare`d when a track starts.
- Mixtape segments: the engine plays the parent stream and watches `timeupdate`; at
  `segmentEnd` it advances. When the next track is the adjacent segment of the same
  `videoId` it only updates the current track (no `src` swap). Position, duration,
  scrubbing and Media Session `setPositionState` are segment-relative.
- Crossfade (0–12 s) uses a second `<audio>` element and only runs on desktop
  (not iOS / standalone PWA). The setting shows "Not available on iPhone" there. Gapless
  everywhere comes from pre-resolved URLs plus the synchronous swap.
- A service worker (`/sw.js`) adds offline support, registered only in production builds
  in a secure context (HTTPS via Tailscale serve, or localhost). Over plain HTTP it is
  simply absent and everything streams as before. It never changes a server answer: it
  serves downloaded audio (with Range), cached artwork and cached JSON only when it has
  them, and for JSON only when the server is unreachable. See `docs/ARCHITECTURE.md`,
  "Offline and downloads". The manifest and apple meta tags handle Add to Home Screen.
