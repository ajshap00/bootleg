# Player

MiniPlayer and Now Playing screen play a queue of tracks with audio streamed from `/api/stream`.

## Sub-features
- `player-play` starting a track shows the MiniPlayer (mobile) / PlayerBar (desktop >=1024px) with title and artist, audio advances. Built, `player`.
- `player-nowplaying` tap `Open Now Playing: <title>` on the mini player (desktop: `Open Now Playing` on the artwork) opens `role=dialog` named `Now Playing`; `Close Now Playing` button, Escape or swipe down dismisses. Built, `player` (mobile).
- `player-controls` `Play`/`Pause`, `Next`, `Previous`, `Seek` (`role=slider`), `Queue`, `Lyrics` buttons. Auto-advance proven; pause/prev not yet driven.
- `player-queue` desktop right panel `complementary` named `Queue` (toggle via `Queue` button). Built, `player` (desktop).
- `player-mediasession` lock-screen controls. Not provable without a real iPhone.

## How to get to it (user POV)
- Tap a track from search/album/artist (pending pages); tap the MiniPlayer for Now Playing.

## Driving it with Playwright harness
Preconditions: launched backend, internet, and the **vite dev server** (the hook `window.__bootleg = {play, store, progress, engine}` exists only in dev, not in `frontend/dist`):
```
cd frontend && BOOTLEG_API=http://127.0.0.1:<backendPort> npx vite --port <p> --strictPort &
VERIFY_PORT=<p> harness/run.sh player      # BROWSER=webkit for WebKit
```
Journey `player` (both viewports): `apiLogin`, in-page fetch `/api/search?q=frank%20ocean%20nights`, click once (gesture), `__bootleg.play(songs.slice(0,3), 0)`. Asserts: `<audio>` currentTime advances >2 s over 3 s and not paused; `#player-slot[data-slot]` is `mini`/`bar` and shows the title. Mobile: tap mini player, Now Playing dialog visible, screenshot, `store.seek(duration-3)` (progress store holds duration), wait for current title to become `songs[1]`, dialog shows it, audio still advancing, close. Desktop: click `Queue`, panel visible, screenshot `desktop-bar-queue.png`. Evidence `evidence/<RUN_ID>/player/`.

## Gotchas
- WebKit on this WSL host: `canPlayType('audio/mp4; codecs="mp4a.40.2"')` is `''` (no GStreamer AAC) and the page crashes ("Target crashed") when the engine loads audio. Playback in WebKit is unverified here, not an app bug; login-ui still runs in WebKit.
- Seek goes through the store (`seek(d-3)`), not a dragged scrubber; scrubber pointer drag is not driven.
- Desktop Home shows endless skeletons (placeholder page), not a player issue.
- WebKit enforces gesture rules like iOS, so the journey clicks first. Lock-screen and Media Session stay unverified.
- A cold `/api/stream/<id>` (never played, no cached upstream URL) takes ~15 s here (403 warm-up polling). Engine `STALL_MS` is 15 s, so a first play can be skipped to the next queue item. Journeys pre-warm with `GET /api/stream/<id>` + `Range: bytes=0-1`.
