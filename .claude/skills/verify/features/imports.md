# Imports

Route `/import` (desktop sidebar `Import`; no mobile nav link yet, see gaps).

## Sub-features
- `import-youtube` `Playlist link` input + `Import` button; POST `/api/import/youtube`; on success toast and navigate to `/playlist/<id>`. Built, journey `social`. Link built from a search result's `playlists[0].playlistId`: `https://music.youtube.com/playlist?list=<id>`.
- `import-spotify` file input (`input[type=file]`, hidden, aria `Choose a Spotify CSV file`) takes an Exportify CSV (<= 5 MB, <= 1000 rows). Review screen: per-row Accept/Skip/Alternatives, `Accept all high-confidence`, name field `Playlist name`, `Create playlist (N)`. Built, `social`.
- Review state survives leaving /import (zustand store); Back discards with Undo toast. Not driven.

## Driving
`harness/run.sh social`. The journey writes a 3-row CSV (Thinkin Bout You, Nights, Pyramids by Frank Ocean) to the OS tmp dir. Spotify matching hits YouTube Music (internet).
Evidence: `<viewport>-import.png`, `<viewport>-spotify-review.png`.
