# Shares

- `share-send` track row context menu (desktop right-click) -> `Share…` -> `dialog name=Share`, `radiogroup Send to` (other users), `Message`, `Send`. Built, journey `social` (desktop; mobile long-press sheet path not driven).
- `share-receive` recipient Home shows `region name="Shared with you"` teaser (links to `/shares`); `/shares` inbox lists `from <user>`, message, play button. Built, `social` (bob, mobile viewport).
- Not driven: playlist shares, Accept (`POST /api/shares/:id/accept`), seen markers.
Needs users alice + bob (`python -m app.manage adduser bob --password bob-pass-123`).
