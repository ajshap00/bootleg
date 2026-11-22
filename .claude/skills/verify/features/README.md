# Bootleg verification map

Maintained source for verifying user-facing behavior. Read this, then the feature file you need.

## Baseline preconditions
- Launch with `scripts/launch.sh` (port 8790+, fresh data dir). Run `scripts/doctor.sh`; require all `ok`.
- Seeded state: one admin user `verify` / `verify-pass-123`. No library, playlists or history.
- Rebuild `frontend/dist` after frontend changes, or you test a stale bundle.
- Search/stream journeys need internet (YouTube Music).

## Driving conventions
- Harness: Playwright in `harness/` (`harness/run.sh <journey>`, `BROWSER=webkit` for WebKit). API: `scripts/api-journey.sh`.
- Viewports: mobile 390x844 (touch, TabBar) and desktop 1440x900 (Sidebar). Cover both unless the file says otherwise.
- Prefer ARIA roles and names. Authenticate with `apiLogin(context)` from `harness/lib.mjs`.
- WebKit approximates iOS Safari; it cannot prove lock-screen playback or Media Session. Report those as unverified.

## Proof and skip reporting
- Evidence goes to `evidence/<RUN_ID>/<feature>/` (screenshot per viewport, ARIA snapshot, `result.json`).
- Report an unbuilt feature as "not built", with the attempted step. Never pass it through another path.

## Features
- [App shell](./shell.md) - navigation, layout at both viewports. Built, journey `shell`.
- [Login](./login.md) - API login into browser (built, journey `login-api`); login page UI built, journey `login-ui`.
- [Streaming API](./streaming-api.md) - search and Range-correct audio relay. Built, `api-journey.sh`.
- [Player](./player.md) - mini player, bar, Now Playing, queue. Built, journey `player` (needs vite dev for the hook).
- [Search](./search.md) - search page. Built, journey `catalog`.
- [Catalog](./catalog.md) - album, artist, ytplaylist pages. Built, journey `catalog` (needs vite dev).
- [Library](./library.md) - liked/saved/history pages. Built, journey `library` (vite dev, users alice+bob).
- [Playlists](./playlists.md) - create, picker, reorder, undo, rename, play. Built, journey `library`.
- [Settings](./settings.md) - account, admin section visibility. Built, journey `library`.
