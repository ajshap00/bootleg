# Playlists

Route `/playlist/:id`; add-to-playlist picker (`role=dialog` "Add to playlist"); desktop sidebar list. Built, journey `library` (same run as library.md).

## Proven by the journey (both viewports)
Create via picker "New playlist" -> name -> Create; add 2 more via picker; 3 tracks server-side; Edit -> drag the `Reorder <title>` handle -> Done -> order persisted (API + after reload); remove through row menu then toast `Undo` restores; rename via `More` -> `Rename`; `Play` advances `audio.currentTime`.
- Ownership: another user's `GET /api/playlists/<id>` is 404.
- Drag with `page.mouse` works with Framer Reorder when moved in steps.

## Not covered
Swipe-to-remove gesture, cover upload, delete + undo, shuffle, virtualized big playlists.
