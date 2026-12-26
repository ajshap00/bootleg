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
- SoundCloud track: `id = videoId = "sc:<numeric track id>"`, `source: "soundcloud"`
  (see "SoundCloud" below). Clients URL-encode ids in paths (`sc%3A123`).
- imported Spotify track: `id = videoId = "spotify:<Spotify track id>"` (or `"spotify:h:<16 hex>"`, a
  hash of normalized `artist|title`, when the export has no track URI: Account-data rows and local
  files), `source: "spotify"`, no artwork, `duration` = longest imported play.
- catalog track (an album track YT Music hides, see "Official catalog"): `id = videoId =
  "spotify:<Spotify track id>"` (`source: "spotify"`) or `"itunes:<Apple track id>"` (`source: "itunes"`,
  the Apple fallback), with title, artist, album, duration, artwork and explicit flag from the catalog.
- `spotify:` and `itunes:` tracks are resolve-on-play: not playable as such. Clients call
  `GET /api/resolve/{id}` and play the returned Track instead (see "Spotify listening history" below).
  `/api/stream/{id}` and `/prepare` accept these ids too and serve the match (so downloads work; the
  audio is cached under the catalog id). `Source = "ytmusic" | "youtube" | "soundcloud" | "spotify" | "itunes"`.
- mixtape segment: `id = "<parentVideoId>@<segmentStart as integer seconds>"`,
  `videoId = parentVideoId`, `segmentStart`/`segmentEnd` set. The parent may be a SoundCloud
  id (`sc:123@190`).

When a client sends a Track to the backend (like, add to playlist, history), it sends
the full Track object; the backend upserts it into the `tracks` table by `id`.

## YouTube access

Only `backend/app/youtube_service.py` imports `ytmusicapi` or `yt_dlp`. Only
`backend/app/soundcloud_service.py` talks to SoundCloud.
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
| POST | /api/admin/update-ytdlp | – | `{ok, before, after, changed, output}` (admin only; runs `pip install -U yt-dlp yt-dlp-ejs` in the current interpreter) |

First user created is admin. CLI: `python -m app.manage adduser <name> [--admin]`
(prompts for password), `python -m app.manage update-ytdlp`.
The server also runs the same update by itself (`app/ytdlp_updater.py`): shortly after startup, daily, and after a
stream resolve or upstream 403 that looks like a stale yt-dlp (at most hourly). `BOOTLEG_YTDLP_AUTO_UPDATE=0` turns it off.

### Catalog
| Method | Path | Response |
|---|---|---|
| GET | /api/search?q= | `SearchResults` (plus `artistGenres`, see "Personalized search") |
| GET | /api/search/personal?q= | `PersonalResults`: the user's own songs matching the query (see "Personalized search") |
| GET | /api/search/unreleased?q= | `PersonalResults`: the user's top artists' unreleased songs matching the query (2.5 s box) |
| GET | /api/me/taste | `TasteProfile` (see "Personalized search") |
| GET | /api/search/youtube?q= | `Track[]` (plain-YouTube yt-dlp results; `[]` when that search fails) |
| GET | /api/search/soundcloud?q= | `SoundCloudResults` `{tracks: Track[], sets: YtPlaylistSummary[]}` (see "SoundCloud"; empty lists when SoundCloud fails) |
| GET | /api/search/suggest?q= | `string[]` |
| GET | /api/artist/{browseId} | `ArtistPage` (`unreleased` is always `[]` since 2026-11-23: use the endpoint below) |
| GET | /api/artist/{browseId}/unreleased | `UnreleasedResults` `{tracks: Track[], degraded: bool}` (see "Artist unreleased") |
| GET | /api/album/{browseId} | `AlbumPage` (a `sc:<setId>` id returns that SoundCloud set, so a saved set opens; `spotify:<albumId>` / `itunes:<collectionId>` returns a catalog-only album, see "Official catalog") |
| GET | /api/ytplaylist/{playlistId} | `AlbumPage` (kind `"playlist"`; a `sc:<setId>` id returns that SoundCloud set, kind from its `set_type`: album/ep/single, else playlist) |
| GET | /api/track/{videoId} | `Track` (SoundCloud ids: from api-v2) |
| GET | /api/related/{videoId} | `Track[]` (YT Music watch playlist minus the seed; for autoplay. SoundCloud ids: SoundCloud's related tracks) |
| GET | /api/lyrics?videoId=&title=&artist=&duration= | `Lyrics` (LRCLIB `/api/get` → LRCLIB `/api/search` (cleaned title, ±3 s duration); if no synced result yet, Lrcmux, NetEase and ytmusicapi lyrics run concurrently (6 s each, 8 s total) and the first synced one in that order wins, else the first plain one (LRCLIB first); only if nothing found: Genius (strict artist+title match) → AZLyrics (last resort, 6 h backoff after 403/429) → else 404. Lrcmux/NetEase are adapted from Lyrica, see `backend/app/lyrics_providers/LICENSE-LYRICA`; `source` is `lrclib`/`lrcmux`/`netease`/`ytmusic`/`genius`/`azlyrics`) |

Search runs YT Music (`ytmusicapi.search`: mixed, `songs`, `albums`, `artists`, `videos`
filters) concurrently; plain YouTube (`yt-dlp` `ytsearch20:`) is the separate `/api/search/youtube`.
- `albums`/`artists` = mixed results first, then the filtered searches, deduped by browseId.
  The Top-result artist card carries its id only in `artists[0].id`.
- Spotify picks the official songs, albums and artists when configured: see "Spotify-first search".
- `top`: YT Music's top result, except when the query normalizes equal to `artists[0].name`
  and YT's top is not itself an exact title match: then that artist.
- `youtube` = YT Music `videos` results, excluding videoIds in `songs`. Loose-song promotion: when `top` is null or a track whose
  normalized title is not contained in the normalized query, and the normalized title of
  `youtube[0]` is contained in the normalized query, `top` becomes that track.
Cache search, artist, album responses in memory for 10 minutes (degraded searches 30 s, see below). The artist page fetches the
full album/singles lists (`get_artist_albums`, no item cap) rather than the first ~10, adds back any
of the page's first ~10 that the full list omits (YT's grid can drop one, e.g. J. Cole's "4 Your Eyez
Only"; a page item whose normalized title + year is already in the grid is not added), and sorts
each list newest first (stable; undated last). An artist page whose full list failed shows the
first ~10 and is cached 30 s only.

### Official catalog (`backend/app/spotify_catalog.py`, `itunes.py`, `catalog_merge.py`)
YT Music hides region-blocked tracks and albums (J. Cole's "4 Your Eyez Only" showed 1 of 10 tracks;
Drake's "Views" and Kendrick Lamar's "DAMN." were missing from their artist pages). The Spotify Web API
is the official catalog, the Apple iTunes Search/Lookup API the fallback when Spotify fails, is not
configured or has no match. Audio still comes from YouTube / SoundCloud.
- Spotify: client credentials from `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` (env or `backend/.env`;
  missing = Spotify skipped). Token cached until expiry, refreshed on 401; `market=US`; 429 waits for
  `Retry-After` (up to 3 s, once), a longer one pauses Spotify until then. Development-mode limits:
  `limit` ≤ 10 (artist albums are paged), no batch track endpoint, album track items have no ISRC.
- Apple: `country=US`, keyless, generic User-Agent, token bucket (burst 8, 20/min), 403/429 pause it.

### Last.fm song tags (`backend/app/lastfm.py`, `song_genres.py`)
Song-level genres for the home genre mixes (see "Genre fit" under For You). Optional:
- Key: `LASTFM_API_KEY` (env or `backend/.env`; a read-only API key, no secret or signature needed).
  Missing = Last.fm skipped: genre mixes use MusicBrainz artist genres, broad genres only.
- Calls: `track.getTopTags` (artist, track without feat., `autocorrect=1`), and `artist.getTopTags`
  when a track has no tag that maps to a genre. User-Agent `Bootleg/1.0`, token bucket 4 requests/s,
  10 s timeout, no retries. Error 6 (not found) is a miss; transport errors, 5xx, rate limiting (29,
  pauses calls 2 min) and a rejected key (10, 26, pauses 1 h) are errors and never cached. The key is
  never logged (it is a query parameter, so URLs and httpx exception texts are not logged either).
- Cached in `ExternalCache` as raw tags (`{"v": [[name, count], ...]}`): `lastfm:track:<song key>`
  (normalized primary artist | song title, featured artists dropped) and `lastfm:artist:<normalized
  name>`, 60 days, misses (no tags) 7 days. Genres are mapped at read time, so taxonomy changes need
  no new lookups.
- Background tagging (started at app start, only with a key): songs queued by For You refreshes
  (untagged explore candidates) first, then each user's top 1500 played / liked songs (For You's
  familiar order) without a fresh row, rescanned daily; one lookup at a time at the rate limit (about
  1-2 calls per song: ~1500 songs in roughly 8-12 minutes). Resumes after a restart (tagged songs are
  skipped). While the scan is unfinished, For You refreshes count as partial (refreshed again after
  30 minutes), so mixes pick up new tags.
- Cached in `ExternalCache`: albums and tracks 30 days, artist album lists 1 day, artist ids 30 days,
  YT album → catalog album mapping 1 day (`catmap:<browseId>`). Failures are never cached.
- Artist: candidates are catalog artists whose name normalizes equal to YT's; one is accepted only
  when its releases share a title with the YT page ("Drake" matches five Apple artists).
- Album pages (`GET /api/album/{MPREb_…}`): when the catalog album (same title, editions and subtitles
  allowed, year ±1, explicit unless YT shows the clean edition) has more tracks than YT shows, the page
  lists the catalog's tracks in disc/track order. A catalog track YT has (title similarity ≥ 0.85) is
  YT's track; the others are catalog tracks; YT tracks the catalog lacks stay at the end. `trackCount`
  and `duration` are recomputed. Pairing matches exact titles first; numbered parts must agree ("Pt. 1"
  never takes "Pt. 2"); a page none of whose tracks pair is left unchanged (wrong album). The mapping
  lookup runs alongside the YT call; after YT answers the catalog may take at most 0.3 s more, or 3 s
  when YT's `trackCount` exceeds the tracks it lists (a region-blocked album). Slower: the YT-only page
  is served, cached 30 s, and the lookup finishes in the background (an artist page visit also fills
  the mapping for every album it lists).
- Artist pages: catalog albums the page does not show are added to `albums` (newest first,
  `browseId` `spotify:<albumId>` or `itunes:<collectionId>`): kind album with ≥ 5 tracks only (no
  singles, EPs or compilations; Spotify `appears_on` is not requested, Apple rows credited to another
  artist id are dropped), not matching any shown album/single title (equal, equal without a bracketed
  edition, or one title extending the other by a non-edition, non-sequel subtitle; "DAMN." is not
  "DAMN. COLLECTORS EDITION.", "Tha Carter" is not "Tha Carter III"), twins collapsed (explicit first). Skipped for channel pages and when YT's full
  list failed. The catalog may add 1.5 s after YT; slower merges finish in the background (page cached
  30 s). The Singles row is not filled from the catalog.
- Catalog-only album pages: every track is a catalog track; `artistId` is the artist page that listed it.
  A provider failure answers 502.
- `GET /api/resolve/{id}` (`spotify:` or `itunes:`): `itunes:` → Apple track metadata (album cache, else
  `lookup?id=`); `spotify:<id>` listed on an album page → `GET /v1/tracks/{id}` for its ISRC (once,
  cached 30 days); an imported `spotify:` track → its imported title/artist (unchanged); else a Spotify
  lookup. Then the playlist-import matcher (`match_row`, full cascade, ISRC search first when known,
  duration scored). Among the match and its alternatives scoring ≥ 0.7, the cleanest upload wins: fewest
  title words (before a " | channel" tag) that are neither the song, its artists nor upload noise
  (official, audio, video, lyrics, visualizer, HQ...), so "Change (Official Audio)" beats
  "Change [Dance Freestyle]" and "(432hz)" edits. None ≥ 0.7: 404. `/api/spotify-track/{id}/resolve` is the same for
  `spotify:` ids (older clients).
- Edition twins on YT artist pages: two bracketed editions of one title and year ("Take Care (Deluxe)"
  and "Take Care (Deluxe Version)") show once (the explicit one when YT says which).

### Spotify-first search (`backend/app/spotify_search.py`, 2026-11-23)
`GET /api/search?q=` keeps the `SearchResults` shape; Spotify picks its official part. One Spotify
`search` call (`type=track,album,artist`, `limit=10`: the development-mode cap, 20 answers 400) runs
alongside the YT Music calls below. Audio still comes from YouTube / SoundCloud.
- Budget: Spotify may answer until YT Music has answered, or until 0.6 s after the request started
  if that is later, so search is never slower. Spotify not configured: today's YT-only results.
  Spotify slow, failing or rate limited: the YT-only results too, cached 30 s (the Spotify call
  finishes in the background and fills its own cache). Raw Spotify answers are cached in memory 10 min.
- `spotify: true` on the response when Spotify was merged (absent/false otherwise).
- `songs`: Spotify's tracks in Spotify's order (editions of one recording collapsed, explicit
  first), then YT Music songs Spotify did not list. A Spotify track is paired, one to one, with a YT
  Music song from the same search (same cleaned title, overlapping artists, duration within 3 s, same
  version flags, same explicit flag: YT lists clean editions as separate songs), else with a YT Music
  video by the same rules minus the explicit flag (videos have none; YT region-blocks some songs,
  e.g. J. Cole's "Neighbors", but keeps their official audio upload). A paired video leaves `youtube`.
  The pair is that YT `Track` (ids, source, `artistId`, `albumId` (else the paired album), labels,
  views, duration) with Spotify's title, artist, album name, artwork and explicit flag, so it plays at once. Unpaired: a catalog track `spotify:<trackId>`
  (resolve on play; its row, with ISRC, is cached so `/api/resolve` needs no Spotify lookup;
  `albumId` is the paired YT album when there is one, `artistId` the YT artist of that name from this
  search, else none).
- The client ranks songs by relevance as before (SoundCloud and YouTube rows interleave by score),
  then puts the official rows (`songs` ids) into their slots in the server's order.
- `albums`: Spotify's albums (explicit/clean twins collapsed), then YT albums not paired. A Spotify
  album paired with a YT album of this search (`same_album` title, artist, year ±1) is the YT summary
  (its `browseId`, kind) with Spotify's title, artwork and year, and the `catmap:` mapping is written
  so the merged YT album page opens at once. Unpaired: `browseId` `spotify:<albumId>` (catalog-only
  album page; `catartist:` link written when the artist is on this search's YT artists).
- `artists`: Spotify's artists, then YT artists not paired. Paired by exact normalized name with a
  YT artist of this search (YT summary, Spotify artwork). Unpaired: `browseId` `spotify:<artistId>`.
  `GET /api/artist/spotify:<artistId>` answers the YT artist page of that name (YT `artists` search,
  exact normalized name; mapping cached 30 days; 404 when YT has none); the client then replaces the
  route with the YT id. There is no Spotify-only artist page.
- `top`: YT's pick mapped to its merged row, then the same artist-name and loose-song rules (with
  Spotify's artist order). Client top card (Spotify results only): an album whose title track is the
  best song takes the card.
- Logged per search (`bootleg.catalog`, INFO): YT ms, Spotify ms, total ms, Spotify songs paired vs
  left resolve-on-tap. The client never prefetches a `spotify:` artist (it costs a YT artist search).

### Speed contract (2026-11-22)
- `GET /api/search?q=` answers from YT Music (mixed, songs, albums, artists, videos), each
  call time-boxed to 4 s; a call that fails or times out yields an empty section. Spotify's official
  part is merged in within the same time (see "Spotify-first search"). `youtube` holds
  the YT Music `videos` results (attributed cache-only). Fully successful responses are cached
  10 min; responses with any failed/timed-out call are cached 30 s only.
- `GET /api/search/youtube?q=` → `Track[]`: the plain-YouTube (yt-dlp) results, time-boxed 6 s,
  attributed cache-only, cached like above. The client loads it after `/api/search` renders,
  shows its own skeleton, and drops videoIds already shown in `songs`/`youtube`.
- `GET /api/search/soundcloud?q=` → `SoundCloudResults`: SoundCloud tracks and sets, each call
  time-boxed 3 s (about 0.75 s for both calls in the live check), attributed cache-only, cached like above. Loaded in
  parallel with `/api/search/youtube`; rendered above it ("SoundCloud sets" shelf, then
  "SoundCloud" rows) with its own skeleton rows.
- Stream resolve: the fast `visionos` client is time-boxed to 3 s, then the default clients run.
  Resolved stream URLs are also stored in `ExternalCache` until 5 min before expiry, so they
  survive restarts.
- Client prefetch of upcoming tracks starts only after the current track fires `playing`.
- Responses are gzip-compressed except `/api/stream/*` and `/api/img*`.
- Lyrics for the current track are prefetched when it starts.
- `GET /api/artist/{browseId}/unreleased` answers in about 5 s (artist lookup up to 2.5 s with one
  retry, then all searches together for the rest, at least 2.5 s). Results cached 10 min; degraded
  results 3 s (so the refetch below recomputes and picks up the late searches); empty ones 30 s.
  A refetch never waits on a released-song build that is already running. The client loads it after the artist page with its own skeleton and
  refetches once about 5 s later when `degraded` is true.

### SoundCloud (`backend/app/soundcloud_service.py`, `backend/app/sc_stream.py`)
Unofficial access through api-v2 (`api-v2.soundcloud.com`) with the public web client's
`client_id`: memory → `ExternalCache` (`soundcloud:client_id`, 7 days) → yt-dlp's cache file
(`~/.cache/yt-dlp/soundcloud/client_id.json`) → scraped from soundcloud.com's JS bundles. Only a
401 refreshes it, once per request, single-flight and at most one scrape per 5 minutes (a 403 is
just an error). API calls and media downloads use separate connection pools (16 / 32), so
segment downloads never starve searches, plans or re-signs. Calls: `/search/tracks`, `/search/playlists`, `/playlists/{id}`,
`/tracks?ids=` (hydrate set tracks: only the first few come inline in full, 50 ids per call),
`/tracks/{id}`, `/tracks/{id}/related`, then the transcoding URL + `track_authorization` to sign.
- Ids: tracks `sc:<id>` (`Track.id` and `Track.videoId`), sets `sc:<id>` as
  `YtPlaylistSummary.playlistId`, opened through `/api/ytplaylist/sc:<id>` (frontend route
  `/ytplaylist/:id`, the same album view). Stream id regex: `[A-Za-z0-9_-]{6,32}` or `sc:\d{1,20}`.
- Playable (everything else is dropped everywhere: search, sets, related, matching): `policy` not
  `SNIP`/`BLOCK`, `streamable` not false, and a transcoding with protocol exactly `hls` or
  `progressive` (encrypted HLS = DRM is excluded), not `snipped`, preset AAC 160k (HLS, `audio/mp4`),
  MP3 (`mp3_*`, progressive or HLS) or AAC 96k (HLS). Quality order: AAC 160k > progressive MP3 128k
  > HLS MP3 > AAC 96k. `abr_*` master playlists are ignored.
- Mapping: `title`/`artist` through `clean_title(title, artist)` where the uploader name is
  `publisher_metadata.artist` or else `user.username`; `duration = full_duration / 1000`;
  `views = playback_count`; artwork `artwork_url` (or the uploader avatar) with `-large` →
  `-t500x500`, proxied (`sndcdn.com` is on the image allowlist); labels from `detect_labels`.
  Attribution (cache-only) treats the uploader as an artist channel when the account is
  verified or has publisher metadata.
- Streaming, progressive MP3: `/api/stream/sc:<id>` relays it like YouTube audio (same Range
  handling). Its URL lives only about track length + 100 s, so the URL cache uses a 20 s margin
  for `sc:` ids and never persists them; a 403 re-resolves once.
- Streaming, HLS (`sc_stream.py`): the m3u8 is signed and read, every segment is HEADed (16 in
  parallel, ~0.4 s for 200 segments) and segment 0 is fetched, so the exact total size is known
  before any audio is served. The file is `init (rewritten) + segments` in
  `<data>/sc-cache/<id>.m4a` (`.mp3` for MP3 segments), written sparse as `<id>.part` and renamed
  when complete. The init rewrite sets the `mvhd`/`tkhd`/`mdhd` durations (0 upstream) to the
  EXTINF sum, adds `mehd`, and appends one `sidx` (v1) indexing every segment (sizes from the
  HEADs, durations from EXTINF, timescale and start time from segment 0's own `sidx`); each
  segment's own `sidx` box is renamed `free` (same size). Without the single index Chromium's
  `loadedmetadata` took 2.3–2.6 s on a cold 33-min mix (it walks every segment's boxes); with the
  segment `sidx` boxes left in it reported only the first segment's length. Range requests are answered at once with exact `Content-Length`/
  `Content-Range` (the init comes from memory, so Safari's `bytes=0-1` probe needs no segment);
  bytes beyond what is on disk wait for their segment, which is fetched first (plus 3 read-ahead);
  a background fill downloads the rest through 6 process-wide slots (readers' own segments skip
  the queue) and pauses once a track has had no reader for 30 s (the partial file resumes on the
  next request). Each response holds a lease with its own fd, taken before the response is
  returned, so finishing, renaming or evicting cannot affect a body in flight. The init rewrite
  is bounds-checked and verified by re-parsing; on any problem the original init is used
  unchanged (and renditions over 65535 segments get no `sidx`). Concurrent requests share one plan and one
  fetch per segment. Expired segment URLs (403/410) re-sign once and map by index (sizes must
  match). `POST /prepare` plans the track and fetches its first 3 segments only. Finished files
  are kept with LRU eviction at 2 GB total, `.part` files counted (mtime touched on each serve;
  files being served are skipped); `.part` files are
  deleted at startup, and at most 8 unfinished entries nobody is reading (prepared, never
  played) stay open. Measured (2026-11-22, Chromium): cold start 0.4 s (2.5 min track) to
  0.66 s (33 min mix) to `loadedmetadata`, seek into a not-yet-downloaded part ~70 ms, duration
  exact.
- Priority: official songs keep coming from YT Music first. For unofficial material SoundCloud
  comes before plain YouTube: search section order, unofficial tapes (sets, full uploads and
  per-track search before YouTube), imports (local-file rows search SoundCloud first; other rows
  try SoundCloud after YT Music songs/videos and before plain YouTube), artist page `unreleased`
  (adds SoundCloud `"<artist> unreleased"`).
- Mixtape mode works on long SoundCloud uploads: `/api/mixtape/sc:<id>` reads title, uploader,
  duration and description timestamps from api-v2; segments get `source: "soundcloud"`.
- Lyrics: the backend skips the YT Music lyrics lookup for `sc:` ids (title/artist sources only).

### Artist attribution for fan uploads (`backend/app/attribution.py`)
Plain-YouTube tracks (fan uploads, leaks) are credited to the real artist when evidence allows.
- Candidates, in order: the primary artist of a `"Artist - Title"` split (feat./ft./&/x/, removed);
  a leading known artist name in the title (`"Lil Wayne Unreleased Song"`); `"by X"`; description
  lines like `Artist: X`; hashtags (`#lilwayne`); the channel name only when it is an artist
  channel (`- Topic`, `VEVO`, or YT Music artist).
- Each candidate is confirmed with a YT Music `artists` search: exact normalized name match → the
  track gets `artist` = canonical name and `artistId` = that browseId. Lookups are cached in
  `ExternalCache` for 30 days (misses too), 4 concurrent, and skipped when YT Music errors.
- Applied to: search `youtube` results, artist page `fromYoutube`, artist unreleased, assembled
  unofficial tapes, and tracks recorded to history/likes when they lack `artistId`.
- Artist unreleased: see "Artist unreleased" below. It attributes with the page artist pinned
  (`prefer_known`): a candidate equal to the artist wins over earlier candidates that are not
  looked up yet, unless one of those is already confirmed as someone else.
- SoundCloud tracks go through the same attribution: candidates from the title, and the
  publisher artist or uploader only when the account is verified or has publisher metadata
  (that evidence is remembered in memory per `sc:` id so history/likes/playlist adds, which
  only get the client's Track, are credited the same way). History, likes and playlist adds
  attribute cache-only before writing.
- Stats: artists group by `artistId` when present, else by normalized primary artist
  (feat. removed). A name that no play carries an id for is resolved through the attribution
  cache (`attr:artist:<name>`), so YT Music, YouTube and SoundCloud plays of one artist land on
  one row with the YT Music browseId; the label is the canonical name when known, else the most
  common display name; artwork prefers a YT Music song's.
- Backfill: 60 s after startup a background task credits stored YouTube/SoundCloud tracks
  without `artistId` (cached answers first, then at most 200 YT Music lookups per start, 1 s
  apart, stopping on the first YT Music error). It never blocks requests.

### Artist unreleased (`backend/app/unreleased.py`)
`GET /api/artist/{browseId}/unreleased` → `{tracks: Track[], degraded: bool}`.
- Sources, all started together: YT Music `videos` and yt-dlp searches for `"<artist> unreleased"`
  and `"<artist> leak"`, and SoundCloud `"<artist> unreleased"`. A search not back by the deadline
  keeps running; its result is kept in memory for 10 min (a failure for 1 min), so the client's
  refetch gets it at once. `degraded` = a search is still running or failed during this request,
  or the released-song set is not complete yet. A plain channel (not an artist) returns `[]`.
  An artist lookup that fails twice returns `{tracks: [], degraded: true}`.
- Kept: uploads (`youtube`/`soundcloud` sources) attributed to this artist, not the page's top
  songs. Then, in order:
  1. Junk dropped: `spotify_match` junk words (type beat, reaction, review, instrumental, full
     album, ...) and version kinds sped up/slowed/cover/karaoke/instrumental, `titles.py` fan-made/AI
     words, plus lyric videos ("lyrics on screen", "(Lyrics)", "with lyrics", "- Lyrics"), bass
     boosted, hour loop, 432 Hz, 8D audio, karaoke, full EP/mixtape/tape uploads, and a
     `(… Remix)` naming someone other than the artist ("(Unreleased Remix)" stays). Words that
     also name songs count only inside a qualifier (brackets or after " - "): N hours, loop,
     clean version, extended, 8D, cover, instrumental ("24 Hours", "Cover Girl", "How To Love" stay).
  2. Released songs dropped: the title key (`attribution.title_key`: brackets, feat., leak words and
     a leading artist removed; also the parts around " - ") equal to, or within 0.9 similarity of,
     a released song's key (the fuzzy match needs the same numbers: "Hustler Musik 2" is not
     "Hustler Musik"). Kept anyway when the title marks another take: OG, demo, early/alt/
     original/first version, reference, unmastered, rough mix. A plain leak/unreleased/snippet
     marker does not count.
  3. Duplicates collapsed: same key (an alternate take keys apart from the plain song) and the same
     song length (within max(10 s, 10 %); a snippet or an unknown length always matches). Best copy:
     full song over snippet (< 60 s or "snippet"), then verified SoundCloud uploader, then not a
     visualizer/music video, then most views, then longest.
  4. Most viewed first, max 25.
- Released songs: the artist's YT Music Songs playlist (up to 500), every single title, and the
  tracklists of all albums and EPs (`get_album`, 2 at a time, up to 80, one retry each). Cached in
  `ExternalCache` `released:v1:<browseId>` for 7 days when the Songs playlist was read and at most a
  quarter of the tracklists failed; built in a background task (single flight per artist) and kept
  in memory for 10 min either way. Until it is ready, the page's own songs and singles are used.
- Concurrent requests for one artist share a run.

### Track overrides (`backend/app/overrides.py`, `backend/app/routers/track_overrides.py`)
Corrected song details, e.g. a leak credited to the uploader instead of the real artist.
**Global**: this is a private server, so every user sees an override and any logged-in user can
edit or reset it (the last editor is recorded).
| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/track-overrides/{trackId} | – | `TrackOverride` (`edited: false` and null fields when none) |
| PUT | /api/track-overrides/{trackId} | `TrackOverrideInput` (partial) | `TrackOverride` |
| DELETE | /api/track-overrides/{trackId} | – | `TrackOverride` (reset: back to the original) |

- `TrackOverride = {trackId, edited, title, artist, artistIds, album, albumId, explicit, updatedBy
  (username), updatedAt, original: Track | null (stored, without the override), track: Track | null
  (what every response serves now)}`. A null field is not overridden.
- PUT: only the fields sent change; `null` or `""` clears one; clearing every field deletes the
  override. `track` = the client's copy: required (else 404) when the server never stored the track,
  so the original is kept for a reset. Limits: title/artist/album ≤ 300 chars, albumId ≤ 100, at most
  10 `artistIds`, each a YT channel id (`UC…`), a `spotify:<id>` search artist (resolved to its YT
  artist id, 422 when there is none) or an artist some user saved; anything else is 422. Linking
  artists (`artistIds` non-empty) needs an `artist` name (422), so stats group under that name.
- Effect: `artistIds[0]` becomes `artistId` (the artist link and the stats identity); `[]` unlinks
  (`artistId` null). Every linked artist's `GET /api/artist/{id}/unreleased` lists the track first;
  an override whose `artistIds` omits an artist removes the track from that artist's list.
- Applied on the way out, never stored into `tracks.data`: stored-track reads (`tracks_repo.load_tracks`:
  playlists, likes, history, shares), search (all three), artist, album, YT playlist, track, related,
  unofficial tape, resolve, Connect state/commands, and stats (`routers/stats.py::_metas`, so plays count
  under the corrected artist). `upsert_track` puts the stored originals back into overridden fields, so a
  client re-sending a served Track (like, playlist add, history) never overwrites the original.
- The table is small and kept in memory, reloaded on every write; cached catalog responses stay
  original and get the override per request.

| Method | Path | Body | Response |
|---|---|---|---|
| PATCH | /api/track-overrides | `TrackOverrideInput` without `track`, plus `trackIds` (1–500 stored tracks) | `TrackOverride[]` |
| GET | /api/track-overrides/albums?q=&artist_ids= | – | `AlbumSuggestion[]` |
| GET | /api/track-overrides/artwork?track_id= or ?album_id= (&title=&artist=&artist_ids=) | – | `ArtworkSuggestion[]` |
| POST | /api/track-overrides/artwork/upload | multipart `file` (jpg/png/webp, ≤ 5 MB; else 415/413) | `{url: "/api/img/cover/art-<hex>.<ext>"}` |
| GET / PUT / DELETE | /api/track-overrides/album-art/{albumId} | PUT `{artworkUrl}` (null/"" = reset) | `AlbumOverride` |

- More `TrackOverrideInput` fields: `albumId` (a picked album: the song links to that page),
  `trackNumber` (1–999, order inside a custom album) and `artworkUrl` (the song's own art).
- **Custom albums** (`backend/app/custom_albums.py`): an override with an `album` name and no
  `albumId` is served with a derived `albumId` `custom:<slug>-<hash>` of (primary artist, name with
  case and spacing ignored). Primary artist = `artistIds[0]`, else the track's own `artistId`, else its
  artist name. Sending a `custom:` id stores no id (it stays derived), so renaming one song moves only
  that song. `GET /api/album/custom:…` answers an `AlbumPage` built per request (never cached): songs by
  `trackNumber` (unnumbered last), then by the date the override was first saved; title as the first
  song added spells it; artwork = the album artwork override, else the first song's. `ArtistPage.customAlbums`
  lists the custom albums whose songs link that artist, minus any that only repeat one of the artist's real
  releases (title equal after dropping edition brackets). Overrides with a real `albumId` never form one.
- PATCH (bulk, one transaction): same field rules as PUT on every listed track (404 when one was never
  stored). A custom album renamed for all its songs moves its album artwork override and saved-album
  entries to the new id.
- `AlbumSuggestion = {albumId, title, artist, artistId, year, artworkUrl, kind, source: custom|artist|library,
  trackCount, match}`. Sources: your custom albums (`trackCount` songs); the linked `artist_ids`' releases from
  the in-memory artist page cache and the last unofficial list served for that artist (`albumId`
  `unofficial:<id>`, `kind: mixtape`); your library (saved albums, and albums of stored tracks in your likes,
  playlists and history). No network. `match`: 0 exact, 1 prefix, 2 word prefix, 3 substring, 4 every typed word
  starts a title word (case, accents, punctuation ignored); sorted by match, then source, 12 per source, 30 max;
  an empty `q` lists the linked artists' custom albums and releases. A custom album that repeats a real release
  of the linked artist is dropped. The client adds the search API's albums itself (400 ms debounce, 3+ chars).
- `GET /api/album/unofficial:<id>` answers the unofficial tape as an `AlbumPage` (`kind: mixtape`); the app
  routes such song album links to `/unofficial/<id>`.
- **Artwork.** `artworkUrl` (song or album) must be an uploaded `/api/img/cover/art-…` file, a `/api/img?u=…`
  URL, or a plain URL, the last two only on the image proxy's host allow-list; stored and served as
  `/api/img…` (422 otherwise). An uploaded file is deleted once no override uses it.
- Album artwork overrides (`album_overrides`: albumId, artworkUrl, originalArtworkUrl) apply to every
  served model with that `browseId`/`albumId` and an `artworkUrl` (album pages, album cards in search,
  artist pages, saved albums; not the home feed, which does not apply overrides) and to that album's songs
  whose own art is not overridden. `originalArtworkUrl` (the cached page's art at the first PUT) goes back
  into a never-stored song a client saves while the override is on.
- `ArtworkSuggestion = {url, label, source: original|album|spotify|apple|youtube|artist|track}`. Song: its
  stored art, its album's art, YouTube thumbnails derived from the video id (maxres/hq/sd; no YouTube call),
  one Spotify search (song art) and one Apple search (1000 px), each cached 30 days in `external_cache`
  (`artsuggest:`), and the linked artists' releases from the artist page cache. Album: original art, its
  songs' art, Spotify and Apple album searches. Failed catalogs only drop their tiles.

### Unofficial releases (mixtapes not on streaming)
| Method | Path | Response |
|---|---|---|
| GET | /api/artist/{browseId}/unofficial | `UnofficialRelease[]` (empty when the artist cannot be mapped) |
| GET | /api/unofficial/{id} | `UnofficialTape` (`id` = MusicBrainz release-group UUID or `genius:<albumId>`; anything else 404) |

Sources are MusicBrainz (`backend/app/musicbrainz.py`, the only module that calls it), Genius
public JSON (`backend/app/genius.py`, the only module that calls it for discographies: generic
desktop browser User-Agent, 1 request / 0.5 s, 10 s per call, cached 7 days) and, when
`BOOTLEG_WIKI_CONTACT` is set, Wikipedia/Wikidata (`backend/app/wikipedia.py`, the only module
that calls them).
- Process-wide gate at 1 request / 1.1 s, retry 503 with backoff, generic User-Agent
  `Bootleg/1.0 ( self-hosted )` with no personal data. Background work (warm-up, refreshes,
  genres) waits until no user call is queued or was made in the last 3 s.
- Persistent cache in SQLite table `ExternalCache(key, value_json, fetched_at)`. TTL 7 days,
  empty results included.
- Artist mapping: MusicBrainz artist search by name or alias (`artist:"X" OR alias:"X"`, cache key
  `mb:artist:v2:`). Accept only an exact normalized name match with score >= 90, and only when no
  other candidate also matches exactly at >= 90; with no name match, one exact alias match at >= 90
  ("Kanye West" is an alias of "Ye"). Ambiguous names return `[]`.
- Artist lookup `artist/<mbid>?inc=url-rels+release-groups&type=mixtape/street` (cache
  `mb:lookup:v1:<mbid>`): the Wikidata link and the artist's Mixtape/Street groups in one call.
  MusicBrainz lists at most 25 groups there, so with 25 the groups come from the paged browse
  `release-group?artist=<mbid>&type=mixtape/street` instead.
- List: those groups, with statuses from browsing `release?artist=<mbid>&type=mixtape/street&inc=release-groups`
  (paged), grouped by release group, keeping each release's status (Official, Promotion,
  Withdrawn, Bootleg, or none). Cache key `mb:mixtapes:v2:<mbid>`.
- Sources row `unofficial:sources:v1:<artist>` (MusicBrainz groups, Genius projects, Wikipedia
  lists; stored only when no source failed): served for 7 days, then served stale while a
  background refresh (every source fetched again) runs; a failed refresh is retried after 10 min.
  The artist page (`GET /api/artist/{id}` without `prefetch`) starts the shelf's build, which
  starts from the artist's name before the page is built; the shelf's request joins it.
  `unofficial_warm.py` rebuilds the sources of the top 50 saved / most played / liked artists
  once a day (first run 10 min after start) when missing or within a day of expiry.
  Cold cost: 4 MusicBrainz calls (search, lookup, two release browses), 3 when no second source
  lists any title, 5 when a corroborated promo EP is part of a numbered series.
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
  which points to "Drake albums discography"). The same page also yields the "free release"
  titles: only sections whose heading contains mixtape, free, promotional, street or unofficial.
  Cache key `wiki:mixtapes:v2:<wikidata id>` (`{v: titles|null, free: titles}`), 7 days, "no
  list" included; failures are not cached.
- Wikimedia refuses API clients whose User-Agent has no contact, so Wikipedia lookups run only
  when the owner sets `BOOTLEG_WIKI_CONTACT` (a URL or e-mail); the User-Agent is then
  `Bootleg/1.0 (self-hosted; <contact>)`.
- Then drop primary type `Single`. Drop titles matching the artist's official albums/singles
  after normalization and stripping `(Deluxe…)`, `(Remastered…)`-style suffixes. Dedupe by
  normalized title (a group with an Official/Promotion/Withdrawn release wins). Newest first.
- Projects outside Mixtape/Street (pure rules `extra_releases`, `genius_only`). Evidence: J. Cole's
  "Any Given Sunday #1–5" (2011 free weekly EPs) are MusicBrainz EP groups with no secondary type
  (#1, #2, #5 Promotion; #3, #4 no status), absent from the Wikipedia discography, and listed as
  Genius projects (#1, #2, #5). MusicBrainz's 13-track "Any Given Sunday" compilation is
  Bootleg-only and stays out.
  - MusicBrainz: `release?artist=<mbid>&type=ep|album&status=promotion|withdrawn&inc=release-groups`
    (cache `mb:promo:v2:<mbid>`; skipped when the artist's Genius projects and Wikipedia list name
    nothing) plus `release-group?artist=<mbid>&type=ep` (cache `mb:eps:v2:<mbid>`; only when a
    promo group a second source names ends in a series number). A group with a
    Promotion/Withdrawn release is listed when a second source names the same title (strict match,
    no "(subtitle)" allowance): one of the artist's own Genius projects or the Wikipedia list.
    Promotion alone is not enough (Drake's fan-made `Drake "Drizzy" Rogers.` is a Promotion
    release). An EP of the same numbered series as a listed group (same title minus the trailing
    number) is listed too. Never: Single, secondary types other than Compilation (Live, DJ-mix,
    Remix, ...), Bootleg-only, instrumental/deluxe/live/remix editions, official or already listed
    titles.
  - Genius only (`genius:<albumId>`): a Genius project credited to the artist whose title the
    Wikipedia free-release sections name, when no MusicBrainz group (any status) has that title.
    Skipped: "(Unofficial)", re-release, deluxe, instrumental, live, anniversary, A/B-side and
    other editions. Example (2026-11-23): Chief Keef's "Mulah Express" (2010), on Genius and in
    the Wikipedia mixtape table, with no MusicBrainz group.
  - Both kinds are also checked with a YT Music `albums` search `"<artist> <title>"` (6 s; answer
    cached 7 days as `unofficial:streaming:v1:<artist>:<title>`; a failure keeps the title, not
    cached), because the artist page's album list is sometimes cut short by YT Music errors.
  - The Genius projects come from `search/multi` (artist with the exact normalized name) and
    `artists/<id>/albums` (cache `genius:projects:v1:<name>`); a Genius failure skips both kinds.
- `artworkUrl` = `/api/img?u=https://coverartarchive.org/release-group/<id>/front-250`
  (Genius projects: their `cover_art_url`, proxied; `genius.com` is on the image allowlist).
  The image proxy also allows `coverartarchive.org` and `archive.org` subdomains and follows
  up to 3 redirects, re-checking the allowlist at every hop. A 404 cover returns 404 and the
  client shows its artwork fallback.

Resolve (`/api/unofficial/{id}`, cached 7 days in `ExternalCache`, key `unofficial:tape:v2:<id>`).
Header and tracklist come from MusicBrainz, or for `genius:<albumId>` from Genius `albums/<id>` and
`albums/<id>/tracks` (cache `genius:album:v1:<id>`; track lengths unknown, so length rules are
skipped). The steps are the same for both:
1. YT Music `albums` search `"<artist> <title>"`; an exact normalized title + artist match means
   it is on streaming: `status: "streaming"`, `albumBrowseId`.
1a. SoundCloud set (`/search/playlists` `"<artist> <title>"`, searched together with step 1).
   Accept rule `unofficial_match.set_reject`: the full-video title/artist/reject-word rules below
   (artist in the set title, uploader or publisher artist); `track_count` within 0.6–1.6× the
   MusicBrainz count (+1), at least 3 when unknown; length within 0.6–1.6× the total when known.
   Closest track count first; up to 2 sets are hydrated and the first with at least half of its
   tracks playable wins: `status: "assembled"` with those SoundCloud tracks (`album` = tape title).
1b. SoundCloud full-length upload (`/search/tracks` `"<artist> <title>"`): same accept rule and
   tracklist requirement as step 2 → `status: "video"`, `videoId: "sc:<id>"` (opens in mixtape mode).
   A SoundCloud failure makes the result non-cacheable and falls through. So does a YouTube/YT Music
   failure in steps 1 and 2 (album search, full-video search): the next steps still run.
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
   track, SoundCloud `/search/tracks` `"<artist> <track>"` (no retry), then `yt-dlp` search, then
   YT Music `videos` filter. 3 concurrent;
   retry once on 0 results. A source that errors (YouTube 403 throttling) is skipped for the
   rest of the tape. Results touched by any lookup error are returned but not cached. Accept rule:
   - The cleaned track title is contained in the video title. Artist in title or channel.
   - Length within ±15% or ±20 s when known; generic titles (Intro, Outro, Skit,
     ≤3 characters) need ±10%.
   - Same reject words as step 2.
   Matched tracks go in `tracks` (plain videoId identity, `sc:<id>` for SoundCloud); unmatched titles go in `missing`.
   `status: "assembled"`, or `"not_found"` when nothing matched.

### Stream + images
| Method | Path | Notes |
|---|---|---|
| GET/HEAD | /api/stream/{videoId} | Relays audio (`sc:<id>`: see "SoundCloud" for HLS assembly). Full `Range` support: forwards the client's Range upstream, returns 206 with `Content-Range`, `Content-Length`, `Accept-Ranges: bytes`, correct `Content-Type` (`audio/mp4` for m4a). No Range: 200 with full length. Must answer Safari's `bytes=0-1` probe correctly. Resolved URLs cached in memory until `expire` query param minus 5 min; on upstream 403/410 re-resolve once and retry. Stream with an `httpx.AsyncClient`, chunked, close upstream when the client disconnects. |
| POST | /api/stream/{videoId}/prepare | Resolves and caches the URL ahead of time. `{ok: true, loudnessDb: number \| null}`: see "Volume leveling" |
| GET | /api/img?u= | Proxies artwork. Allow only hosts ending in `ytimg.com`, `googleusercontent.com`, `ggpht.com`, `coverartarchive.org`, `sndcdn.com`, `archive.org` (redirects followed, max 3, allowlist re-checked per hop). Sets `Cache-Control: public, max-age=604800`. Also serves uploaded playlist covers via `/api/img/cover/{file}`. |

#### Volume leveling
- `loudnessDb` is the track's loudness in dB relative to YouTube's target (-14 LUFS); positive
  means louder. It comes from the direct visionos `/player` answer: the picked m4a format's
  `loudnessDb`, else `playerConfig.audioConfig.loudnessDb`, else `trackAbsoluteLoudnessLkfs -
  loudnessTargetLkfs`. `perceptualLoudnessDb` is absolute LKFS and is never used. Values outside
  ±40 dB are dropped. It is stored with the cached stream URL (`StreamInfo.loudness_db`).
- `null` when unknown: a yt-dlp resolve (yt-dlp does not expose loudness), SoundCloud, or a cache
  row written before this field existed.
- Player (`frontend/src/player/leveling.ts`, `engine.ts`): gain = `TARGET_OFFSET_DB (5) - loudnessDb`
  (a target of about -9 LUFS) clamped to [-12, +6] dB; without the EQ graph only cuts apply; unknown = 0 dB. The engine calls `/prepare` for a track whose loudness it does not
  know yet. Setting: Settings → Playback → "Volume leveling" (default on, `bootleg-player`
  storage).
  - Element in the EQ's Web Audio graph (EQ turned on): per-element GainNode, boost and cut,
    ~50 ms ramp, limiter at -1 dBFS at the end of the chain.
  - Otherwise: cut only, multiplied into `element.volume`. iOS ignores `element.volume`, so there
    leveling works only with the experimental EQ on. The app does not build a Web Audio graph for
    leveling alone.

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

### Listening stats (`backend/app/routers/stats.py`, `stats_agg.py`, `genres.py`)
| Method | Path | Response |
|---|---|---|
| GET | /api/stats/overview | `StatsOverview` |
| GET | /api/stats/artist/{artistKey} | `ArtistStats` (404 when never played) |
| GET | /api/stats/album/{albumKey} | `AlbumStats` (404 when never played) |
| GET | /api/stats/genre/{genre} | `GenreStats` (empty lists for an unknown genre) |

Query, all endpoints: a range, `sort=streams|minutes` (default streams; every list and every
`rank` follows it), `tz` = the client's UTC offset in minutes east (−840…840, default 0; local days
for custom ranges and the timeline). Overview also takes `limit` (1–1000, default 50) per list;
drill-down lists are complete (genre tracks: top 100).
- Range: `days` = 7, 30, 90, 180, 365 or 0 (all time), default 30; or a custom `from` + `to`
  (local ISO dates, both inclusive, at most 10 years apart). Anything else → 422.
  `range = {days: number | null, start: string | null, end: string}` echoes it (`start` null = all time).
- Keys: `artistKey` = the YT Music artistId, else `name:<norm(primary artist)>`; `albumKey` = the YT
  albumId, else `name:<norm(album)>|<norm(primary artist)>` (URL-encode them). Keys come from every
  track the user ever played, so they are stable across ranges. A name-only album (Spotify imports)
  merges into the albumId most tracks of the same artist with the same album name carry
  (edition words such as "(Deluxe)" ignored). A song played from a Spotify import and from YT
  Music is one track row (same artist key + title without "feat."), whose `track` prefers the YT
  Music Track (an imported `spotify:` Track plays through the resolve path).
- Metrics: a stream = one history row. `seconds` = imported plays' seconds actually played
  (`ms_played`), plus the track's full `duration` for each live play: the client posts a live play
  once, at the 30 s threshold, so its `position` (~30 s) is not time listened. Live minutes are
  therefore an upper-bound approximation for skipped tracks.
- `StatsOverview = {range, sort, totals, timeline, tracks: TrackStat[], artists: ArtistStat[],
  albums: AlbumStat[], genres: GenreStat[], genresPartial}`;
  `totals = {streams, seconds, tracks, artists, albums, daysActive}` (distinct songs/artists/albums
  and local days with a play); `timeline = {bucket: 'day'|'week'|'month', points: {start, streams,
  seconds}[]}`: days up to 92 days, ISO weeks (Monday) up to 2 years, else months, empty buckets
  included, from the range start (all time: the first play) to its end.
- `TrackStat = {rank, track: Track, streams, seconds, artistKey, albumKey}`;
  `ArtistStat = {rank, key, name, artistId, artworkUrl, streams, seconds, genres}`;
  `AlbumStat = {rank, key, title, artist, artistKey, albumId, artworkUrl, streams, seconds}`;
  `GenreStat = {rank, genre, streams, seconds, artistCount, artists (top 3 names), artworkUrls}`.
- `ArtistStats = {range, sort, artist (rank 0 = no plays in the range), artistCount, totals,
  firstPlayed, lastPlayed (all time, ISO), timeline, tracks (every song of theirs played in the
  range), albums}`. `AlbumStats` has the same shape with `album`, `albumCount` and the album's
  tracks (only plays from that album). `GenreStats = {range, sort, genre, totals, timeline,
  artists, tracks, genresPartial}`.
- Genres: MusicBrainz, per artist name: `find_artist` (exact normalized name, score ≥ 90, one
  match), then `artist/{mbid}?inc=genres+tags`; MB `genres` are the tags on MB's curated genre list,
  so free-form tags never count; the top 3 by votes are kept, lowercase. Cached 30 days in
  `ExternalCache` (`genres:artist:<norm(name)>`), misses as `[]`. An artist's plays count fully
  toward each of its genres. Requests read the cache only; the 30 most-streamed artists of the
  range without a cached entry are queued (bounded queue of 100, one sequential worker behind the
  1 req/s MusicBrainz gate, at most `BOOTLEG_GENRE_LOOKUPS` = 1000 artists per process start).
  `genresPartial` is true while any of them is queued, so the client refetches until it clears.
- Speed: one `GROUP BY track_id` per period plus one `GROUP BY day` for the timeline, on the
  covering index `ix_history_stats (user_id, played_at, track_id, seconds)`; track JSON is parsed
  in Python once per distinct track. 100k plays answer in about 0.5 s. Stats never trigger
  matching or network lookups on the request path.

### Personalized search (`backend/app/taste.py`, `backend/app/routers/taste.py`, 2026-11-25)
Per user, never part of the shared `/api/search` cache. All three endpoints require a session.

- `GET /api/me/taste` -> `TasteProfile` `{artists: [{name, artistId, weight}], genres: [{name, weight}], updatedAt}`.
  - Streams use the Stats rule and identity (`listens.stream_cond`, `routers/stats._per_track`,
    `stats_agg.build_identity`): an artist is the primary credited artist, merged by artistId or
    normalized name as Stats merges it ("J. Cole" / "J.Cole" are one artist).
  - Artist score = all-time streams + streams in the last 365 days (recent streams count double)
    + 3 per liked track + 1 per track in any of the user's playlists. `weight` = sqrt(score / top
    score), top 300, best first. `artistId` is the artist's YT id (`UC...`, the one most streams
    carry), else null.
  - Genres: cached genres (`genres.cached`, cache-only) of the top 100 artists, each genre scoring
    the sum of its artists' weights, normalized so the top genre is 1; top 30. Missing artists are
    queued (`genres.schedule`) once per build.
  - Built off the event loop (about 1 s for ~300k plays) and cached in memory 15 minutes per user
    (single flight). Each build also warms the Unreleased shelf (`GET /api/artist/{id}/unreleased`
    cache) of the top 5 artists with a YT id in the background, two at a time.
- `GET /api/search/personal?q=` -> `PersonalResults` `{query, tracks: [{track, plays, liked, origin: "library"}]}`.
  - The user's songs: a stream, a like or a playlist entry. A song is Stats' song key (a Spotify
    import and the YT Music copy are one song; `plays` sums its streams; the playable copy is the
    `track`). `liked`: any copy is liked.
  - Match: the title (with track overrides) holds every query word as a whole word, words
    normalized like `spotify_match.normalize` (lowercase, accents and punctuation removed, "&" =
    "and"). Stopwords (the, a, an, of, and, to, in, on, for, with, by, at, feat, ft, featuring) are
    dropped unless the query is only stopwords. The last typed word matches as a prefix once it has 3+
    characters. A query under 2 characters answers `[]`.
  - At most 15, most plays first, then liked. Answers from the in-memory index built with the taste
    profile (one small read loads the 15 tracks); never calls the network. Track overrides applied.
- `GET /api/search/unreleased?q=` -> `PersonalResults` with `origin: "unreleased"`.
  - The Unreleased shelves of the user's top 5 taste artists with a YT id (shelf cache first, else
    the shelf lookup), titles matched by the rule above, at most 10, ordered by artist weight then
    the shelf's order. `plays` = the user's streams of that track id, `liked` likewise.
  - The whole request takes at most 2.5 s (a cold profile build included): shelves not ready by then
    are left out and keep running in the background (the next keystroke finds them cached). Never
    errors on a timeout or a failed shelf.
- `GET /api/search?q=` also returns `artistGenres: {artist: string[]}`: for every artist string
  the results show (top, songs, albums, artists, youtube), the cached genres of its primary artist,
  keyed by that exact string and also by the primary artist's name ("Kanye West feat. Jay-Z" and
  "Kanye West"). Artists without cached genres (or with none found) are absent.
  Added per request on a copy, never stored in the shared search cache; up to 10 missing artists
  per search are queued for the genre worker (which skips names already queued).

### Home (`backend/app/routers/home.py`)
| Method | Path | Response |
|---|---|---|
| GET | /api/home/new-releases | `{items: NewRelease[], pending, updatedAt}`; `NewRelease = {browseId: "spotify:<id>", title, artist, artistId (YT artist browseId \| null), releaseDate: "YYYY-MM-DD", kind: album\|single\|ep, trackCount, artworkUrl}` |
| GET | /api/home/rediscover | `{albums: [{key, title, artist, albumId, artworkUrl, streams, lastPlayedAt}], artists: [{key, name, artistId, artworkUrl, streams, lastPlayedAt}]}` |
| GET | /api/home/for-you | `{tracks: Track[], mixes: [{id, kind, genre, tracks: Track[], updatedAt}], albums: [{albumId, title, artist, artistId \| null, artworkUrl \| null, because}], artists: [{name, artistId, artworkUrl (null), because}], pending, updatedAt}`; `tracks` = the For You mix's tracks (older clients). Mix order (each only when it has songs; `genre` is null except for genre mixes): `{id: "for-you", kind: "for_you"}`, `{id: "new-for-you", kind: "new_for_you"}`, `{id: "on-repeat", kind: "on_repeat"}`, `{id: "release-radar", kind: "release_radar"}`, up to 5 genre mixes `{id: "genre:<slug>", kind: "genre", genre: "<genre as cached, e.g. hip hop>"}` (slug: lowercase, non-alphanumerics -> `-`), `{id: "repeat-rewind", kind: "repeat_rewind"}`. A mix's `updatedAt` (ISO UTC): New for You = the local Monday 00:00 its week began, Release Radar = the local Friday 00:00 its week began, the rest = the refresh that built them (`null` only in answers cached before it existed). `mixes: []` before the first refresh and for users with no history. `kind` is missing in answers a client cached before it existed: tell the kind by id. `because` = the user's artist whose seed song led to it |
| GET | /api/home/dive-in | `{albums: [{key, title, artist, albumId, artworkUrl, playedTracks, trackCount \| null}], artists: [{key, name, artistId, artworkUrl, playedTracks, streams}]}` |

- New releases: needs Spotify (`spotify_catalog.enabled()`), else `{items: [], pending: false, updatedAt: null}`. The request never waits on Spotify. The per-user result is cached in `ExternalCache` (`home:new-releases:<userId>`): fresh for 6 h (30 min when some artist lookup failed). A stale or missing result starts one background refresh per user and the request returns the stale items (or `[]`) with `pending: true`; poll again later.
- Refresh: the user's 10 most streamed artists of the last 90 days (topped up from all time), looked up one at a time with `spotify_catalog.artist_candidates` + `artist_recent` (first page of `album` and `single`, exact day dates only, cached 1 day). Kept: released within the last 90 days and not in the future, one row per release (`same_album`; an album or EP wins over a single of the same title), newest first, at most 24. Writes `catartist:spotify:<albumId>` so the catalog album page links back to the YT artist. If every artist lookup fails nothing is written and, for 10 minutes, the endpoint answers `pending: false` without starting another refresh (no retry storm while Spotify rate-limits).
- Rediscover: DB only. Albums (>= 6 streams) and artists (>= 10 streams) whose last play, all time, is more than 60 days ago and that have an `albumId` / `artistId`; most streamed first, 12 each.
- For you: never waits on YouTube. Cached per user in `ExternalCache` (`home:for-you:<userId>`): fresh 12 h (30 min when some seed failed, 1 h when no seed was usable). Stale or missing starts one background refresh per user and returns the cached lists with `pending: true`. A user with no plays and no likes gets empty lists with `pending: false` and no refresh. If every seed lookup fails the old cache is kept and, for 10 minutes, the endpoint answers `pending: false` without retrying.
- For you refresh: up to 8 seed songs, one per artist, alternating the most streamed songs of the last 90 days and the newest likes. A seed needs a YouTube id: the song's stored YT/YTM track, else (for `spotify:` imports) the cached resolve answer (`import-match:v2:full:…`, row built as `spotify_enrich._yt_row`); no network lookup, otherwise skipped. Each seed's YouTube Music radio (`youtube_service.related`, 25 tracks, 3 at a time). Kept: YTM songs with an album, without live/remix/sped up/slowed/fan-made/leak/mixtape labels or `spotify_match.has_own_version` flags. Ranked by how many seeds returned the song, then best position: For You's radio explore songs and the New for You pool (100 cached, at most 3 per artist). Artists: candidate primary artists with an artistId the user has not played, by song count, 40 cached.
- Genre fit is per SONG (`song_genres.py`, `genre_taxonomy.py`, `lastfm.py`). Raw tags map to canonical genres only through the taxonomy (a tree of 268 genres under 18 top-level ones, ~160 aliases, aliases such as hip-hop / hiphop / rap -> hip hop and rnb / r&b / rhythm and blues -> r&b, and the longest trailing words that name a genre: "experimental hip hop" -> its own id, "funk rock" -> rock); anything else (seen live, favorites, years, moods, artist names) is ignored. A song's genres: its Last.fm track top tags with a count >= 20 % of its top tag's, weight = count / top count (aliases merge by max), source `track`; when none maps to a genre, its artist's Last.fm top tags (same rule), else the artist's cached MusicBrainz genres (weights 1.0, 0.9, ...), at half weight, source `artist`; else untagged. A song fits genre G when a track-level genre is G or a descendant of G with weight >= 0.3; an artist-level genre counts only as its top-level genre, only for a top-level G (hip hop, r&b, pop, rock, ...), with weight >= 0.15. So artist genres never put a song in trap, pop rap, drill or any other subgenre mix, and untagged songs are in no mix. Without `LASTFM_API_KEY` every song is artist-level (MusicBrainz): broad genre mixes only. The refresh still queues up to 40 unknown related / radio artists for a MusicBrainz lookup (`genres.schedule`), and up to 300 untagged explore candidates for Last.fm tags (`song_genres.enqueue`).
- Genre planning (same refresh, before any radio): the user's song-level genre distribution, best first: each familiar song adds its score (below) × the weight of each of its track genres (artist-level: its top-level genres). A genre needs >= 5 familiar songs (song fits) from >= 2 artists. Distinct genres only: a genre whose top familiar artists (artists of its best 50 familiar songs) overlap an already planned genre's by Jaccard > 0.5 is skipped and the next one tried, and so is one with more than 60 % of its best 25 familiar songs among the planned genres' best 25 (a narrower genre of a planned one); up to 7 are planned.
- Genre seeds: per planned genre, up to 4 seeds: the first songs of the same seed order (scan of 80, one per artist) whose song fits it, same YouTube id rules; genres with < 2 seeds get no radio. Each distinct seed's radio is read once per refresh (main and genre seeds overlap), at most 8 + 7 × 4 calls, 3 at a time (in practice far fewer: seeds repeat); `complete` / the failure cooldown count all of them.
- For You and genre mixes are blends (built at refresh, served as built): about half familiar, half explore, at most 3 songs per artist; For You 30 songs, genre mixes 25. Then sequenced: starts with the strongest familiar favourite (top score; a genre mix's top-scored familiar song), never the same artist twice in a row, an artist's songs at least max(2, size / their count / 2) slots apart, familiar / explore alternating where that allows (one side running out, the other fills). An order that already satisfies this is kept.
- Genre mixes, in plan order, at most 5: a genre with more than 60 % of its familiar songs already in an earlier genre mix is skipped; songs an earlier genre mix has are left out (no song in two genre mixes; For You may share familiar songs with them, those go last). Its explore songs must fit the genre one by one (radio picks and artists' top songs alike); related artists are read only when one of their cached MusicBrainz genres is in the mix's top-level genre.
  - Familiar: songs the user streamed or liked (Stats song key), album filler (intro/outro/interlude/skit/bonus) left out. Score = 2·ln(1 + streams in the last 90 days) + ln(1 + all-time streams) + 1.5 if liked. The best ~2× the mix size (at most 6 per artist) are put in a weighted random order (weight e^(1.5·(score − best))) seeded by user + UTC day, so favourites come up most days but not the same ones every day; the rest follow by score. A genre mix's familiar songs are those whose song fits the genre, the ones For You already has last (overlap only to fill). Its blend needs >= 10 songs with >= 5 familiar.
  - Explore: songs the user has not played or liked, from (a) the top songs of the blend's first 8 artists (YouTube artist ids, familiar order), (b) the top songs of up to 2 related artists per blend artist (YT Music's "Fans might also like"; for a genre mix, only related artists in its top-level genre, and every song must fit the genre), round robin up to 3 songs per artist, two of those to one (c) radio pick (the main or genre seeds' ranked radio). An artist's top songs count only where it is the main credit, and only YTM songs with an album, no junk labels, no filler, at most 10 min. No explore song is in two mixes.
  - Artist top songs and related artists: `ExternalCache` `home:artist:<artistId>` (7 days; `get_artist` for related artists + its Songs playlist, first 10, for top songs with durations; the page shelf when the playlist fails), and the stored artist page (`artist_page:v1:<artistId>`, its longer top songs list wins). Misses are looked up at most 12 per refresh (2 calls each, 3 artists at a time), blend artists first, then related artists; the rest wait for later refreshes.
- New for You (weekly): the main seeds' radio candidates (as ranked above, artists the user has not played slightly ahead), then For You's unused explore songs; none that a blend has. 100 cached. Built on the first refresh of a week (local Monday 00:00 to Sunday, server time; `new_week` / `new_built` in the cache) and reused as is by every refresh of that week; the 40 songs the read would show first (unplayed, 2 per artist) are kept out of the blends meanwhile.
- On Repeat (DB only, each refresh): songs (Stats song key) streamed >= 2 times in the last 30 days, most streams first (ties: played last first), album filler left out, at most 3 per artist, 30; none below 10 songs. Sequenced like the blends (no artist twice in a row).
- Repeat Rewind (DB only, each refresh): songs streamed >= 5 times 730 to 180 days ago and at most once in the last 90 days, not in On Repeat, most streams in that window first, filler left out, at most 3 per artist, 30; none below 10. Sequenced the same way.
- Release Radar (weekly, local Friday 00:00 to Thursday): from the cached new releases (`home:new-releases:<userId>`, written by `/new-releases`; needs Spotify) released in the last 14 days. Releases ordered by the user's affinity for the artist (sum of their familiar song scores), newest first; each release's track list via `spotify_catalog.album` (cached 30 days, at most 16 per build, inside `spotify_catalog.background()`; stops on a Spotify pause): an album's first 2 songs, a single / EP's first 3, filler and own-version titles (remix, live...) left out, one song once, at most 3 per artist, 30. Tracks are resolve-on-play `spotify:` Tracks. None below 5 songs. A build is complete when the new releases were refreshed since this Friday 00:00 with every artist answering and every album lookup worked; a complete build is reused until next Friday, an incomplete one is rebuilt on the next refresh (the previous list is served meanwhile).
- Network per refresh: YouTube radio (<= 1 per distinct seed), artist pages (<= 12 lookups, 2 calls each), Spotify album lookups (<= 16, only while the week's Release Radar is not complete, mostly cache hits) and queued MusicBrainz genre lookups (background, <= 40 names) and Last.fm tag lookups (background, <= 300 songs). On Repeat and Repeat Rewind need none.
- For you albums (same refresh): every radio song of every seed (YTM songs with an albumId, not a seed), grouped by albumId. Dropped: albums the user has streamed from (album id or album key, or the same album name + artist key, of any streamed track; or a streamed song by Stats song key among its radio songs) and singles (the album's only radio song is its title track). Ranked: albums with 2+ distinct songs first, then by distinct songs, seeds that returned it, best position; 24 cached. `artworkUrl` = the best-placed song's artwork, `because` = its seed artist.
- For you read (DB only, every request): blends, On Repeat, Release Radar and Repeat Rewind are served as cached (an explore song played since stays; it is familiar now). The cache is `v: 4` (song-level genre mixes; a `v: 3` cache has the same shape, is served, counts as stale, and still hands the week's New for You and Release Radar to the next refresh); a `v: 2` cache (blends, no weekly / repeat / radar mixes) is served the same way (missing mixes left out, `updatedAt` = its refresh time) but counts as stale. New for You drops songs the user has played or liked by Stats song key (artist key + title without feat., so another id of the same song counts) and songs a blend has, at most 2 per artist, 30 tracks. Albums: drops albums now streamed from, keeps up to 8 with 2+ songs and tops up with 1-song albums only up to 6 in all. Drops artists the user has played (Stats artist key or any credited artist name), 12 artists. A cache written before blends existed (no `v`) is served the old way (unplayed songs only, For You plus genre mixes with >= 10 songs left) but counts as stale (refresh starts, `pending: true`).
- Dive in: DB only, all time, Stats identity. Albums with an `albumId` where 1-2 distinct songs were streamed; when the track count is in the cache (Spotify catalog albums, `spcat:album:<id>`) it must be at least songs played + 3 and is returned, else `trackCount: null`. Ranked by streams, 12. Artists with an `artistId`, >= 3 streams and 1-3 distinct songs, outside the 10 most streamed artists, ranked by streams, 12.

### Imports
| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/import/youtube | `{url}` (YT or YT Music playlist URL) | `YoutubeImport` (the created `Playlist` plus `report`) |
| POST | /api/import/spotify | multipart `file` (Exportify CSV) | `SpotifyImportPreview` |
| POST | /api/import/spotify/commit | `{name, tracks: Track[]}` | `Playlist` |
| POST | /api/import/spotify-history | multipart `files` (one or more history JSON files, or the export `.zip`) | `SpotifyHistoryImport` |
| DELETE | /api/import/spotify-history | – | `{removed: number}` (deletes this user's imported plays only) |
| POST | /api/import/soundcloud | `{url}` (SoundCloud set URL: `soundcloud.com/<user>/sets/<name>`) | `YoutubeImport` |
| POST | /api/import/youtube-playlists | multipart `files` (Google Takeout playlist CSVs, ≤ 50) | `YoutubeImport[]` (one per file with videos) |
| POST | /api/import/youtube-history | multipart `files` (Takeout `watch-history.json`, or the Takeout `.zip`) | `SpotifyHistoryImport` |
| DELETE | /api/import/youtube-history | – | `{removed: number}` (YouTube Music imported plays only) |
| POST | /api/import/apple | multipart `file` (Music app playlist export, `.txt` or `.xml`) | `SpotifyImportPreview` (commit with `/api/import/spotify/commit`) |
| POST | /api/import/apple-history | multipart `files` (`Apple Music Play Activity.csv`, or the Apple data `.zip`) | `SpotifyHistoryImport` |
| DELETE | /api/import/apple-history | – | `{removed: number}` (Apple Music imported plays only) |
| GET | /api/resolve/{id} | – | `Track` (playable) or 404 `no playable match found` / `unknown track` (`spotify:` and `itunes:` ids, see "Official catalog") |
| GET | /api/spotify-track/{id}/resolve | – | same as `/api/resolve/{id}` for `spotify:` ids |

#### Spotify listening history (`backend/app/spotify_history.py`)
Spotify privacy-data downloads become real play history (stats, history list) with the original
timestamps. Nothing is matched to YouTube at import time.
- Formats, detected per row: Extended streaming history (`Streaming_History_Audio_*.json`, older
  `endsong_*.json`: `ts` UTC end time, `ms_played`, `master_metadata_track_name`,
  `master_metadata_album_artist_name`, `master_metadata_album_album_name`, `spotify_track_uri`) and
  Account data (`StreamingHistory_music_*.json`, older `StreamingHistory<n>.json`: `endTime`
  `"YYYY-MM-DD HH:MM"` UTC, `artistName`, `trackName`, `msPlayed`).
- Uploads: any number of JSON files, or zips. In a zip only those history file names are read
  (by base name; video and podcast files are ignored), in memory, never extracted: at most 5000
  entries, and at most 200 MB of history JSON is read across the whole upload (counted on the
  decompressed bytes, so a zip bomb stops there). Total upload ≤ 200 MB (413).
- A play counts when `ms_played ≥ 30000` (Spotify's threshold); shorter rows are
  `playsSkippedShort`. Rows without a track name or artist (podcast episodes, audiobooks, videos)
  and unreadable rows are `skippedOther`. No countable rows at all → 400.
- Each distinct song is stored once as a `spotify:` Track (see Track identity); an existing Track
  row is kept as is. Its `artistId` comes from the attribution cache (`attr:artist:<norm(artist)>`)
  at import time. After an import, and 90 s after startup, a background task confirms uncredited
  imported artists with YT Music (most played first, cached answers first, then at most 300
  lookups per run, 1 s apart, stopping at the first YT Music error) and stores the `artistId` on
  their Spotify tracks, so stats merge them with YT Music / YouTube / SoundCloud plays.
- History rows: `played_at` = the export's timestamp (end of the play), `seconds` = ms_played /
  1000, `source` = `"spotify_import"` (Extended) or `"spotify_import_short"` (Account data); live
  plays keep `source` NULL. Inserted in batches of 10k rows per transaction (`INSERT OR IGNORE`).
- Idempotent: a unique partial index on `(user_id, track_id, played_at) WHERE source IS NOT NULL`
  drops plays already imported, so re-uploading the same files changes nothing and a newer export
  adds only the new plays (`duplicates` counts those plus repeats inside the upload).
- Extended history supersedes Account data: Account-data plays inside the time span covered by
  this user's Extended plays are dropped on upload (counted in `duplicates`) and already-imported
  ones in that span are deleted when Extended files arrive. Outside that span both formats are
  kept; a song then appears under two Track ids (`spotify:<id>` and `spotify:h:…`), while its
  artist still merges.
- `SpotifyHistoryImport = {playsImported, playsSkippedShort, skippedOther, duplicates, tracks,
  artists, range: {from: string | null, to: string | null}}`; `tracks`/`artists` count distinct
  songs/artists among the upload's countable plays, `range` their first and last timestamps (ISO).
- Playing an imported track: `GET /api/spotify-track/{id}/resolve` runs the playlist-import matcher
  (`match_row`, full cascade: ISRC-less YT Music songs, videos, SoundCloud, plain YouTube) for
  `title`/`artist`/`album`, cached 30 days in `ExternalCache`, and returns the match when its
  confidence ≥ 0.7, else 404. The client swaps the Track before playing; the new play is then
  recorded under the playable id; stats merge both into one song row (same artist, same title without "feat.").
- Schema changes for existing databases run at startup (`db.migrate`): `ALTER TABLE history ADD
  COLUMN` for `source` / `seconds` when missing, plus `CREATE INDEX IF NOT EXISTS` for both
  indexes.

Local files: Exportify rows whose Track URI is `spotify:local:<artist>:<album>:<title>:<seconds>`
(URL-encoded, `+` = space) are parsed from the URI when CSV columns are blank, file-name noise (track
number, extension) is removed, and "Artist - Title" is split when the artist is blank. They skip the ISRC
step and search SoundCloud, then YT Music videos, then plain YouTube, then YT Music songs; leak/unreleased/snippet/remix words
in the source are not penalized, UGC uploads are accepted, an artist must show in the title or channel, and
type-beat/reaction videos are rejected. `SpotifyMatch.query.local` is `true` for these rows and
`needsReview` is set below confidence 0.8 (0.7 for other rows). A row with no usable title returns no match.

Matching (`backend/app/spotify_match.py` scores, `routers/imports.py` runs the cascade). Each
source song goes through these searches in order and stops at the first one whose best candidate
scores ≥ 0.85: (a) the ISRC (Spotify rows that have one; a hit counts only when title, artist and
length agree), (b) YT Music songs `"<clean title> <primary artist> <featured artists>"`, (c) songs
with all credited artists (or the title alone for a single artist), (d) YT Music videos, (e)
SoundCloud tracks, (f) plain YouTube via yt-dlp (failures such as 403 are tolerated; SoundCloud
and yt-dlp are not retried). A failed or empty songs search is retried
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
artist, 5 s duration bucket, ISRC; key prefix `import-match:v2`); "no match" and results after a failed search are not cached. At most 4 rows run at once.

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

#### Other services (`backend/app/external_imports.py`, `routers/imports.py`)
- **SoundCloud set** (`/soundcloud`): the URL is resolved with api-v2 `/resolve` (`sc.resolve_set`);
  the set's tracks are hydrated and kept in order as `sc:` tracks (album = set title for album/EP/single
  sets). Nothing is searched: every playable track is `kept`, the rest (preview-only, blocked) are
  `missing` with their titles. Not a set → 400 before any request; unknown/private set → 404;
  SoundCloud failure → 502. Profile likes are not supported.
- **Takeout playlists** (`/youtube-playlists`): each CSV's rows start after the header row containing
  `Video ID` (older exports put a playlist metadata block above it); ids must be 11-character video
  ids. A file without that column (the `playlists.csv` index) or without valid ids is skipped. Each
  id is looked up (`yt.video_item`: YT Music watch entry, else yt-dlp video info), then runs the same
  `resolve_item` rules as the YouTube URL import (4 at once across all files); an id that cannot be
  found is `missing` with the id as its title. Playlist name = file name without `.csv` and a
  trailing `-videos`. ≤ 5 MB and ≤ 1000 videos per file; files with no available video make no
  playlist; no playlist at all → 404 (400 when no file listed videos).
- **YouTube Music history** (`/youtube-history`): `watch-history.json` (JSON format; an HTML export →
  400), uploaded alone or inside the Takeout zip (also a zip inside the zip). Only entries with
  `header: "YouTube Music"`, a `titleUrl` with `v=<id>`, a channel in `subtitles[0].name` and no
  `details` (ads) count; the rest are `skippedOther`. Title = `title` without "Watched ", split with
  `clean_title` against the channel (" - Topic" / VEVO removed). Plays keep the video id as track id
  (a new Track row is `source: "youtube"`, duration 0, YouTube thumbnail; an existing row is kept, and
  the first live play's client copy replaces the stub). `seconds` is NULL (counts as a stream at the
  track's length), `played_at` = `time` (start of the watch), history `source = "youtube_import"`.
  No credits or enrich jobs.
- **Apple Music playlist** (`/apple`): a Music app export. Text: tab-separated, UTF-16 (BOM, or NUL
  bytes) or UTF-8, header row with `Name`, `Artist` (else `Album Artist`), `Album`, `Time` (seconds
  or m:ss). XML: a plist; the first playlist with items gives the order and the preview `name`
  (else the file name). Rows are matched like Exportify rows (`match_row`, review below 0.7), ≤ 5 MB,
  ≤ 1000 rows; the client commits the reviewed tracks with `/spotify/commit`.
- **Apple Music history** (`/apple-history`): `Apple Music Play Activity.csv` (headers matched
  case-insensitively), uploaded alone or in the Apple zip (two levels of nested zips are searched).
  A row counts when `Event Type` (if present) is `PLAY_END`, `Media Type` is not `VIDEO`, it has
  `Song Name` and `Artist Name` (else `Container Artist Name`), a timestamp (`Event Start Timestamp`,
  else `Event End Timestamp`) and `Play Duration Milliseconds` ≥ 30000; shorter plays are
  `playsSkippedShort` except early skips (< 10 s with `End Reason Type` TRACK_SKIPPED_* or
  MANUALLY_SELECTED_PLAYBACK_OF_A_DIFF_ITEM), which are kept as skips like Spotify history. Album =
  `Album Name` else `Container Album Name`. Songs get the Account-data hash ids (`spotify:h:<hash of
  artist|title>`, `source: "spotify"` Track), so they resolve on play, get artist credits and
  Spotify-catalog enrich, and merge with the same song from Spotify Account data. History
  `source = "apple_import"`.
- Both history imports use `spotify_history.store` (same limits, dedupe on `(user, track,
  played_at)`, one import at a time → 409) and report `SpotifyHistoryImport`; their DELETE removes only
  that source's rows. Spotify Extended history never drops Apple or YouTube plays in its span (only
  Account-data plays).

### Sharing
| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/shares | `{toUserId, kind: "track" \| "playlist", track?: Track, playlistId?: number, message?}` | `Share` |
| GET | /api/shares | – | `Share[]` (inbox, newest first) |
| GET | /api/shares/sent | – | `Share[]` (shares you sent, newest first; each has `to: User` and `seen`) |
| POST | /api/shares/{id}/seen | – | `{ok}` |

`Share.to` (the recipient) is filled only on `/api/shares/sent`; inbox rows return `to: null`.
The web client polls the inbox (`GET /api/shares`) about every 60 s while open and on window focus
to notify about new shares; there is no push channel.

A shared playlist is copied into the recipient's playlists when they open it via
`POST /api/shares/{id}/accept` → `Playlist`.

### Connect (cross-device playback) (`backend/app/connect.py`, `backend/app/routers/connect.py`)

One playback session per user, shared by all of the user's devices. Exactly one device (the
*active* device) plays audio and publishes state. Every other device is *passive*: it shows
what plays, extrapolates progress, sends remote commands and can take playback over.
The session lives in server memory only. After a restart it is empty until the active device
publishes again (within 10 s). Per-track resume (`/api/resume`) still covers a cold start.

**Device identity.** The client creates `deviceId` once and keeps it in localStorage
(pattern `^[A-Za-z0-9_-]{8,64}$`, for example `crypto.randomUUID()`). `name` (≤ 40 chars) comes
from the user agent: "iPhone", "iPad", "Mac", "Windows PC", "Android", "Linux PC". Several tabs
of one browser share one `deviceId`: the newest stream replaces the older one.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/connect/events?deviceId=&name= | – | `text/event-stream` (below). Registers the device. |
| GET | /api/connect/state | – | `ConnectState` (always with `queue`) + `devices: ConnectDevice[]` |
| PUT | /api/connect/state | `ConnectPublish` | `{accepted: bool, state: ConnectState}` (`state` without `queue`). 409 `not_active` when another device is active and `claim` is not set. |
| POST | /api/connect/command | `{deviceId, action, ...fields}`: transport `play` \| `pause` \| `next` \| `prev` \| `seek {position?}`, or a queue edit (below) | `{ok: true}`. Forwarded to the active device as a `command` event with the same fields. 422 when an action's fields are missing. 409 `no_active_device` when no device is active or the active device has no open stream. |
| POST | /api/connect/transfer | `{deviceId, toDeviceId}` | `ConnectState` (with `queue`). 409 `device_offline` when `toDeviceId` is another device without an open stream. |

**Queue edits.** A passive device edits the active device's queue with commands; the active
device applies each to its own queue and republishes. Entries are named by queue item id
(`queueIds`), never by index, so an edit against a slightly stale queue cannot hit the wrong
entry; an unknown id is ignored.
- `queueAdd {tracks, itemIds, at: "next" | "end"}`: Play Next (`next`, front of Next Up) or
  Add to Queue (`end`, after Next Up). The sender mints `itemIds` (one per track, pattern
  `^[A-Za-z0-9_-]{1,64}$`), so it can undo with `queueRemove`. `tracks` holds 1 to 200.
- `queueRemove {itemId}`. The playing entry cannot be removed.
- `queueMove {itemId, toIndex}`: `toIndex` counts within the entry's own section (Next Up, or
  the rest of the upcoming queue); entries never cross sections.
- `playQueueItem {itemId}`: jump to that entry.
- `clearNextUp`.
Picking a song from a list on a passive device does not send a command: it starts playback
there and claims (see "Becoming active").

All bodies are capped at 512 KB (413) and `queue` at 200 tracks (422). Shapes are in
`types.ts` (`ConnectState`, `ConnectDevice`, `ConnectPublish`, `ConnectCommand`, `ConnectEvent`).

**Event stream.** Standard SSE, consumed with `EventSource` (it sends the session cookie). The
response is never gzip-compressed or buffered: `Cache-Control: no-cache, no-transform`,
`X-Accel-Buffering: no`. The first line is `retry: 3000`. A comment line `: ping` arrives
every 15 s when nothing else is sent. Events:
- `state`: `ConnectState`. Sent on connect and after every change. `queue` is present only
  when it changed since the last `state` on this stream (always on the first one); otherwise
  keep the previous queue. Events are coalesced: a slow client gets the latest snapshot, never
  a backlog. Ignore a `state` whose `version` is lower than one already applied.
- `devices`: `{devices: ConnectDevice[], activeDeviceId, serverTime}`. Sent on connect and when
  a device connects, disconnects, or becomes active.
- `command`: `ConnectCommand`. Sent only to the device it targets, in order and never
  coalesced (up to 32 pending per stream; a stream further behind than that is dead).
  `play`/`pause`/`next`/`prev`/`seek` go to the active device. `transferAway` goes to the
  device that lost playback: it pauses and turns passive. `takeOver` goes to the new active
  device and carries `state`: it loads `state.track` at the extrapolated position and plays
  when `state.playing`.
- `bye`: `{reason: "replaced" | "evicted"}`. Last event before the server ends the stream:
  another stream with the same `deviceId` opened (`replaced`), or the user hit the stream
  cap (`evicted`). The client must call `EventSource.close()` and reopen only on the next
  `visibilitychange` to visible or window focus. Otherwise two tabs would replace each other
  every 3 s. Server shutdown ends streams without `bye`, so `EventSource` reconnects.

**Times.** `updatedAt` and `serverTime` are epoch milliseconds (an exception to the ISO rule).
`position` is seconds into the track (segment-relative for mixtape segments, as in the
player). Every event carries `serverTime`. A client keeps `skew = serverTime - Date.now()`
from the latest event, and shows
`position + (Date.now() + skew - updatedAt) / 1000 * rate` while `playing`, capped at
`track.duration`.

**Publishing (active device only).**
- Send `PUT /api/connect/state` on track change, play/pause, seek, queue change, shuffle or
  repeat change, and every 10 s as a heartbeat while active, playing or paused.
- Omit `queue` on heartbeats and on changes that leave the queue the same. The server keeps it.
- `queue` is the upcoming play order flattened (Next Up folded in), at most 200 tracks: send a
  window around the current track, with `index` relative to that window. Send `queueIds`
  (each entry's queue item id, one per track; 422 on a mismatch) with it. The server keeps
  and returns them with `queue`.
- Send `nextUpCount` (entries right after `index` that are Next Up) and `upcomingTotal`
  (tracks left to play, beyond the window too) on every PUT, like `index`: playing a Next Up
  entry changes them without changing the flattened queue.
- `seq` must strictly increase per device, across page reloads too. Use
  `seq = Math.max(Date.now(), lastSeq + 1)`. A PUT with `seq` at or below the last accepted one
  answers `accepted: false` and changes nothing.
- A 409 `not_active` means another device took over: stop publishing and turn passive.

**Becoming active.**
- No device active (fresh session, or the old one timed out): the first device to PUT becomes
  active.
- Starting playback on a passive device (the user picks a song there): send the PUT with
  `claim: true`. The device becomes active and the old one gets `transferAway`.
- "Listen on this device" or the device picker: `POST /api/connect/transfer`. The server
  freezes the position at its own clock, marks the target active, and sends `transferAway`
  to the old device and `takeOver` to the target. The target's stored `seq` resets.

**Liveness.** The active device stays active while it publishes. With no PUT for 30 s it
becomes inactive: `activeDeviceId` turns `null`, `playing` turns `false`, and `position` is
frozen at the extrapolated value. Track, queue and context stay, so any device can offer
"Listen on this device". A dropped event stream alone does not end activity: a locked phone
can keep playing with its stream suspended. `devices[].online` means the device has an open
stream. A disconnected device that is not active leaves the list after 10 minutes. Each user
can hold 10 open streams; an 11th closes the oldest. On server shutdown every stream is
closed, so `EventSource` reconnects to the new process.

**iOS and background caveats.**
- Safari suspends `EventSource` in the background and may not report the drop. On
  `visibilitychange` to visible (and on `online`), close and reopen the stream, and call
  `GET /api/connect/state` at once instead of waiting for the first event. Use the same `GET`
  as a fallback poll (every 10 s) while the stream is not open.
- iOS only starts audio inside a user gesture. Tapping "Listen on this device" counts: in the
  tap handler, start playback from the locally known state (track, position extrapolated)
  first, then send the transfer request. Do not wait for the response or the `takeOver`
  event before calling `play()`.
- A `takeOver` that arrives without a gesture (transfer started from another device) may be
  refused autoplay. The target then loads the track at the position, stays paused, and shows
  "Tap to play here". It still publishes (paused) so the session stays consistent.

### Stream overlay (`backend/app/routers/overlay.py`, 2026-11-26)

A public "now playing" feed for OBS / Streamlabs / StreamElements browser sources (how-to:
`docs/OVERLAY.md`). Data comes from the Connect hub: the active device's publishes (every
change plus the 5 s heartbeat) are the source, so the player sends nothing extra. Overlay
listeners are not Connect devices (never listed, never transfer targets, max 4 open streams per
user, the oldest closed beyond that).

Token: per user, random (`secrets.token_urlsafe(32)`, 43 characters), table `overlay_tokens`.
Stored as is (not hashed) so Settings can show the link again. It grants only the fields below
for its user. Every overlay response is `Cache-Control: no-store`; `token=` is redacted from the
uvicorn access log.

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | /api/overlay/settings | cookie | `{token, path}` (`path` = `/overlay?token=…`); creates the token on first call |
| POST | /api/overlay/token | cookie | same shape, new token. The old one stops working at once; its open streams get `bye {reason: "revoked"}` |
| GET | /api/overlay/now-playing?token= | token | `OverlayNowPlaying` |
| GET | /api/overlay/stream?token= | token | SSE: `nowPlaying` (`OverlayNowPlaying`) on every state change and at least every 15 s; `bye {reason}` (`revoked`, `evicted`) |
| GET | /api/overlay/art?token=&v= | token | the current track's artwork (through the image proxy or the stored cover). `v` is the key in `artworkUrl`; any other value 404. No caller-chosen URL. |

`OverlayNowPlaying`: `{playing: false, serverTime}` when nothing is loaded, else
`{playing, title, artist, album, artworkUrl, durationMs, positionMs, rate, updatedAt, serverTime}`.
`positionMs` is computed at send time; `rate` is 0 while paused, loading or buffering. The
page counts the position on from when it received the update (not from `serverTime`).

Errors: 401 `invalid_token` (missing, malformed, unknown or replaced token); 429 after 30 bad
tokens per IP in 5 minutes, or 300 requests per user per minute.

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
