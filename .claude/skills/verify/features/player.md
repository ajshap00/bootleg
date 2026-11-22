# Player

MiniPlayer and Now Playing screen play a queue of tracks with audio streamed from `/api/stream`.

## Sub-features
- `player-play` starting a track shows the MiniPlayer with title and artist, audio advances.
- `player-controls` play/pause, next, previous, seek.
- `player-nowplaying` MiniPlayer opens the Now Playing screen.
- `player-mediasession` lock-screen controls. Not provable without a real iPhone.

## How to get to it (user POV)
- Tap a track from search/album/artist (pending pages); tap the MiniPlayer for Now Playing.

## Driving it with Playwright harness
Preconditions: launched instance, `apiLogin`, internet.
- **Intended steps (pending).** Get a real track from `GET /api/search?q=frank%20ocean%20nights` (`songs[0]`), then in the page `window.__bootleg.play([track], 0)` (dev hook, only to set up state). Expect the MiniPlayer visible with the track title; read `document.querySelector('audio').currentTime` increase over 3 s and `paused === false`; click pause (name from built UI) and expect `paused === true`; open Now Playing and screenshot at both viewports.

## Gotchas
- pending: feature not built yet. Report "not built" until MiniPlayer and the hook exist.
- Headless autoplay: Chromium may need `--autoplay-policy=no-user-gesture-required`; WebKit enforces gesture rules like iOS, so click something first.
- WebKit here is not iOS Safari: lock-screen and Media Session are unverified.
