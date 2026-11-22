# Library (liked songs, saved albums/artists, history)

Routes `/library`, `/library/liked`, `/library/albums`, `/library/artists`, `/library/history`. Built, journey `library`.

## Driving it
`harness/run.sh library` against the vite DEV server (`BOOTLEG_API=http://127.0.0.1:<backend> npm run dev -- --port <vite> --host 127.0.0.1`, `BASE_URL` = vite URL). Launch the backend with `VERIFY_USER=alice VERIFY_PASS=alice-pass-123` (admin), then add bob: `cd backend && BOOTLEG_DATA_DIR=$VERIFY_DATA .venv/bin/python -m app.manage adduser bob --password bob-pass-123`. Internet needed (search).
- Likes API: `GET /api/library/likes`, `GET /api/library/like-ids`, `DELETE /api/library/likes/<id>` (not `/tracks`).
- Context menu: right-click on desktop; long-press on touch. Touch long-press needs CDP `Input.dispatchTouchEvent` (Playwright mouse events are ignored: pointerType mouse). Items are `role=menuitem` (`Like`, `Add to Playlist…`).
- Evidence: `evidence/<RUN>/library/` mobile-home, mobile-library, desktop-library, `*-bob-*`.

## Gotchas
- Journey clears alice's likes and playlists at the start of each viewport, so reruns work on one instance.
- Upstream `/api/artist/<id>` 502s (YouTube) from card prefetch are flaky; the journey ignores them.
- With the touch held (CDP touchStart without touchEnd) menus stay open; releasing the synthetic touch over a freshly opened sheet closes it. Unconfirmed on a real device.
