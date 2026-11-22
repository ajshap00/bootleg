# Lyrics

`LyricsView` inside Now Playing (mobile dialog) and the desktop queue/lyrics panel. Data `GET /api/lyrics`.

## Sub-features
- `lyrics-lines` Now Playing -> `Lyrics` button -> `role=list name=Lyrics` with `listitem` lines. Built, journey `listening` (mobile).
- `lyrics-sync` synced lyrics mark the current line `aria-current="true"`; it changes as audio plays; tapping a line seeks. Built, `listening` samples the active line every 2.5 s for 40 s and requires >= 2 distinct lines. Tap-to-seek not driven.
- Plain (unsynced) lyrics render as text; empty/404 shows a designed empty state. Not driven.

## Driving
`harness/run.sh listening` (vite dev). Song: "Frank Ocean Thinkin Bout You" (LRCLIB synced). Warm the stream first (journey does).

## Gotchas
- Cold first play ~15 s equals engine `STALL_MS` (15 s): the track can be skipped to the next search result (King Sis "Yeah You", plain lyrics). Journey pre-warms with a Range request.
- Before the first timestamp (7.37 s here) no line is active, so `aria-current` is absent: sample over time.
