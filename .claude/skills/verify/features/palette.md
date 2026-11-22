# Command palette and shortcuts

Desktop only. `PaletteHost` mounted once in the shell (`App.tsx`).

## Sub-features
- `palette-open` Ctrl/Cmd+K opens `role=dialog name="Command palette"` with `combobox` input and `option` rows (Recent searches, Songs, Albums, Artists, Go to...). Built, journey `listening` (desktop).
- `palette-enter` Enter on the active option acts (navigate/play/search) and closes. Built, `listening` (first option was a recent search -> `/search?q=...`).
- `palette-help` `?` opens `dialog name="Keyboard shortcuts"`; Escape closes. Built, `listening`.
- `palette-like` `L` likes the current track; proof is `GET /api/library/like-ids` containing the current videoId. Built, `listening`.
- Not driven: Space/N/P/arrows, `/`, `Q`, `Shift+L`, focus trap/Tab, Cmd+K on mac.

## Driving
`harness/run.sh listening`. Do not click the page body before key presses on the search page (a click can land on a result row and start another track).
Evidence: `desktop-palette.png`, `desktop-shortcuts.png`.
