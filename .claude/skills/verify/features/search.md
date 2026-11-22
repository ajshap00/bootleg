# Search

Typing in Search lists songs, albums and artists; results open album and artist pages and start playback.

## Sub-features
- `search-results` query shows song/album/artist results.
- `search-album` an album result opens its page with a track list.
- `search-artist` an artist result opens its page.
- `search-play` choosing a song starts the player.

## How to get to it (user POV)
- Choose `Search` in the Primary nav (`/search`) and type in the search box.

## Driving it with Playwright harness
Preconditions: launched instance, `apiLogin`, internet.
- **Intended steps (pending).** goto `/search`; `getByRole('searchbox')` (confirm the name) fill `frank ocean nights`; expect a result row whose text contains `Nights`; click it and expect the MiniPlayer (see player.md); go back, open an album result and expect `/album/<browseId>` with a track list; open an artist result and expect `/artist/<browseId>`. Cross-check the visible titles against `GET /api/search?q=` JSON. Screenshots at both viewports.

## Gotchas
- pending: feature not built yet (today `/search` is a placeholder). Report "not built".
- Needs internet; results change over time, so assert on structure and on parity with the API response, not fixed strings beyond the seed query.
