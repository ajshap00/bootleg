# Streaming API

Search finds a track and the stream endpoint relays its audio with correct HTTP Range handling, which Safari requires for playback.

## Sub-features
- `search-api` `GET /api/search?q=` returns songs with `videoId`.
- `stream-probe` `Range: bytes=0-1` returns 206, `audio/mp4`, `content-range: bytes 0-1/<total>`.
- `stream-slice` `Range: bytes=1000000-1000999` returns exactly 1000 bytes.
- `stream-auth` unauthenticated stream returns 401.

## How to get to it (user POV)
- The browser audio element requests `/api/stream/<videoId>`; there is no direct UI path, so this is driven at the API.

## Driving it with curl
Preconditions: launched instance, internet access.
- **Run.** `scripts/api-journey.sh`. Observable: five `PASS` lines, exit 0.
- **Proof.** `evidence/<RUN_ID>/api/{result.txt,search.json,probe.headers,probe.bin,slice.bin}`.

## Gotchas
- Depends on YouTube/yt-dlp; failures can be upstream (check `uvicorn-<port>.log` and `/api/health` `ytdlpVersion`).
- First stream request resolves the URL, so it can take several seconds.
