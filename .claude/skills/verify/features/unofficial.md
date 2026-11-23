# Unofficial releases

Mixtapes not on streaming, listed from MusicBrainz and played from YouTube.

## Sub-features
- "Unofficial releases" shelf on the artist page (after Singles & EPs), loaded by its own query.
- `/unofficial/:id` page: redirects to `/album/:id` (on streaming) or `/mixtape/:videoId` (full video with tracklist), else an assembled track list with a "Not found on YouTube" footer, or an empty state.

## How to get to it (user POV)
Search an artist with mixtapes (Chief Keef, Drake, Lil Wayne) → artist page → scroll to "Unofficial releases" → tap a tape.

## Driving it with Playwright
- Shelf: `page.getByText('Unofficial releases', { exact: true })`; cards: `a[href^="/unofficial/"]`.
- Scroll and click via `el.evaluate(e => e.scrollIntoView())` / `e.click()`; Playwright's stability wait can time out inside the app's scroll container.
- Resolving takes up to ~20 s the first time: wait until the text "Finding this tape" disappears (timeout 60 s), then assert the URL (`/mixtape/`, `/album/`) or a Play button + track rows.
- API: `GET /api/artist/{browseId}/unofficial`, `GET /api/unofficial/{releaseGroupId}` (status, videoId, tracks, missing).

## Gotchas
- Plain YouTube search can return HTTP 403 after heavy use from one IP (throttling); assembled tapes then show many missing tracks and are not cached. Do not run many resolves in a row.
- MusicBrainz is rate limited (1 req/s, frequent 503); results are cached 7 days in the `ExternalCache` table of the instance's DB.
- Check for stray `headless_shell` processes from old runs before driving: one at 100% CPU stalls screenshots and CSS transitions.
