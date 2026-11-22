---
name: verify
description: Drive and prove Bootleg (private music streaming PWA; FastAPI backend + Vite React frontend) the way a user does. Use to launch an isolated instance, run API and Playwright browser journeys (Chromium + WebKit, mobile 390x844 and desktop 1440x900), and capture screenshots/response evidence. Reach for it before declaring any frontend, player, search or auth change done.
---

# Verify Bootleg

Surface: a PWA in the browser (primary) and a JSON/streaming API. Feature recipes live in `features/` (read `features/README.md` first, then the matching file). Everything below runs from the repo root; `S=.claude/skills/verify`.

## Hard rules
- Never edit `frontend/` or `backend/` to make a proof pass. Never run `npm install`/`npm run build` in `frontend/` unless that is your task: FastAPI serves whatever is in `frontend/dist`, so **build the frontend first when you changed it** (`cd frontend && npm run build`), otherwise you are verifying a stale bundle. `doctor.sh` prints the dist build time.
- Drive only the instance you launched (own port, own data dir). Never kill by process name.
- WebKit is only an approximation of iOS Safari. It is NOT a substitute for a real iPhone, especially lock-screen playback, Media Session controls, background audio, PWA install/standalone mode and iOS audio-unlock rules. Anything on that list stays "unverified" until a human checks a real device.

## One-time setup
`$S/scripts/setup-browsers.sh` installs the harness (`$S/harness`, its own package; `node_modules` gitignored), Chromium and WebKit. On hosts without sudo and system libs (this WSL box) it downloads the .debs with `apt-get download`, unpacks them to `~/.cache/bootleg-verify-libs/root` and links them into WebKit's private lib dir; `scripts/env.sh` then sets `LD_LIBRARY_PATH` and `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1` automatically. Playwright is pinned to 1.65.1 because older builds had no Chromium for Ubuntu 26.04. Check with `$S/scripts/doctor.sh` (last line item: chromium launchable).

## Launch
```
export VERIFY_ROOT=/tmp/bootleg-verify   # scratch (default). VERIFY_PORT default 8790 (use 8790+; pick another if busy)
$S/scripts/launch.sh
```
Creates a fresh data dir `$VERIFY_ROOT/data-<port>`, adds admin user `verify` / `verify-pass-123` (`python -m app.manage adduser`), starts `uvicorn app.main:app` from `backend/.venv` with `BOOTLEG_DATA_DIR` set, and returns only when `/api/health` is ok AND login works. PID is in `$VERIFY_ROOT/uvicorn-<port>.pid`, log in `uvicorn-<port>.log`. Two instances can run side by side on different `VERIFY_PORT`/`VERIFY_ROOT`.

## Doctor
`$S/scripts/doctor.sh` (read-only): pid alive, port owned by our pid, health ok, SPA served, unauthenticated `/api/auth/me` is 401, login works, Chromium launches, dist build time. Run first whenever anything looks odd; any `FAIL` means do not drive.

## Drive
- API journey (needs internet: YouTube Music): `$S/scripts/api-journey.sh`. Search `frank ocean nights` -> first `songs[0].videoId` -> `GET /api/stream/<id>` with `Range: bytes=0-1` must be 206, `audio/mp4`, `content-range: bytes 0-1/<total>`; `bytes=1000000-1000999` must return exactly 1000 bytes; unauthenticated stream must be 401.
- Browser journeys: `$S/harness/run.sh [shell] [login-api]` (default both); `BROWSER=webkit $S/harness/run.sh` for WebKit. Journeys are `harness/journeys/*.mjs`; helpers (`apiLogin`, `watch`, `check`, `VIEWPORTS`) in `harness/lib.mjs`. Auth in browser = log in through `context.request.post('/api/auth/login')` so the `bootleg_session` cookie is in the browser context; do not type into a login form unless the feature is the login page.
- Selectors: ARIA first. Navigation is `getByRole('navigation', {name: 'Primary'})` with links `Home`, `Search`, `Library`. Mobile renders it as a bottom TabBar, desktop as the Sidebar; both exist in the DOM at times, so scope with `.locator('visible=true')`. Active link has `aria-current="page"`. Toasts are `role=status`; sheets are `role=dialog` named by title.
- Chromium launches with `--disable-gpu --disable-software-rasterizer` (set in `lib.mjs`): without them every screenshot hangs on this host.
- Dev-only hook once the player ships: `window.__bootleg.play(tracks, index)`. Use it only to set up state when the feature under test is not the track-picking path; the proof of playback itself must go through the UI.

## Evidence
Written to `$VERIFY_EVIDENCE` = `/home/ajshap00/bootleg/.claude/skills/verify/evidence/<RUN_ID>/<feature>/` (gitignored, survives cleanup). Each journey writes `result.json` (PASS/FAIL per check), screenshots at both viewports and an ARIA snapshot; the API journey writes headers, bodies and `result.txt` (cookie jar is deleted). Proof standards: exercise the real user path, not internal setters; capture the action and the resulting state, not only the final screen; check side effects (API state, cookies, console errors, failed requests) next to what is visible; a feature that is not built yet is reported as "not built", never as passed. Mocks only at a boundary that already isolates an external system (YouTube is real here: stream/search proofs need network).

## Cleanup
`$S/scripts/cleanup.sh` kills only the pid in the pidfile (after checking its command line is our uvicorn on our port) and removes the data dir, pidfile and log. Evidence is never touched. Run it after every attempt, including failed ones.

## Not proven here
Real iPhone behavior (see Hard rules); long-running playback; multi-instance concurrency; Docker image (`docker-compose.yml`).
