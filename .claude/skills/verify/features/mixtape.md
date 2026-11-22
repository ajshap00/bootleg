# Mixtape

Long YouTube videos (mixtapes, DJ sets) as a tracklist of segments of one parent stream. Route `/mixtape/:videoId`.

## Sub-features
- `mixtape-open` search "From YouTube" results with the `mixtape` label (or >20 min) show `Open <title> as mixtape` and navigate to `/mixtape/<parentId>`. Built, journey `mixtape`.
- `mixtape-tracklist` page lists tracks (`Play <title> by <artist>` rows), source badge (Chapters/Description/Edited/...), Play, Shuffle, Save as playlist, Edit tracklist. Built, `mixtape`.
- `mixtape-play` playing track 2 seeks the single parent `<audio>` to the segment start; next goes to the next segment with the same `audio.src` (no reload). Built, `mixtape`.
- `mixtape-edit` `Edit tracklist` modal: `Title, track N` / `Artist, track N` / `Start time, track N` inputs, Save. Reload shows the edit and badge `Edited`; Reset (Undo toast) via `DELETE /api/mixtape/<id>`. Edit built, `mixtape`; Reset not driven.

## Driving
Vite dev + backend (see player.md). `harness/run.sh mixtape` (alice). Env `MIXTAPE_ID=<id>` skips search and opens `/mixtape/<id>`. Journey deletes any manual tracklist before and after.
Known good ids (YouTube can change): `RFAWoVoz8FY` (chapters, 8 tracks). `H4wZNjQHboM` (chapters, 26 tracks) currently FAILS to stream: backend relays an upstream 302 with no Location (see Gotchas).

## Gotchas
- Cold stream ~15 s on this host; a mixtape parent that was never played can be slow to start. The journey waits 6 s after click, so run it twice or warm the id (`curl -H 'Range: bytes=0-1' /api/stream/<id>`).
- `H4wZNjQHboM`: `GET /api/stream/H4wZNjQHboM` returns `302` with empty body and no `Location` (backend/app/stream.py relays upstream status < 400). The player then error-skips through all 25 segments (25 identical stream requests) and lands on a related track.
