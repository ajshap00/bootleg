# Stats

Route `/stats` (`Your stats`): range pills `7 days/30 days/90 days` (radiogroup `Time range`), big numbers `Listening time` and `Plays`, top artists, top tracks, `See full history`.

- Renders numbers after real plays. Built, journey `social`: plays a song 36 s (history needs >= 30 s or ended), then asserts `Listening time` + `Plays` and no "Nothing to show yet".
- Empty state (`Nothing to show yet`) for a user with no plays. Not driven.
- Range pill switching not driven.
