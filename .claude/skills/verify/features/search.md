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
Journey `catalog` covers search (see catalog.md). Needs vite dev + internet.
- Search field: `getByRole('searchbox', {name: 'Search'})`; type `lil wayne`, press Enter.
- Result groups are headings `Songs`, `Albums`, `Artists`, `From YouTube` (Songs/From YouTube also `region`s).
- Click a song `Play <title> by <artist>`; expect `audio.currentTime` to advance.

## Gotchas
- Suggestions listbox (`Suggestions`) hides on Enter, blur, Escape and scroll.
- Needs internet; assert structure, not fixed strings.
