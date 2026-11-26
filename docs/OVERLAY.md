# Stream overlay ("Now playing" for Streamlabs, OBS, StreamElements)

BOOTLEG can show the song you are playing on your stream: album art, title, artist and a
progress bar, on a transparent background. It updates live when the song changes, pauses or
seeks.

## Get the link

1. Open BOOTLEG, go to **Settings**, then **Stream overlay**.
2. Pick a style, a theme, and whether to show the progress bar or hide the card when paused.
   The preview shows how it looks (play a song to see it).
3. Press **Copy** next to the link. Use the "streaming PC" link
   (`http://127.0.0.1:8000/overlay?token=…`) when OBS or Streamlabs runs on the computer that
   runs BOOTLEG. From another computer, open Settings from that computer's address (for example
   your Tailscale address) and copy the "Link from this address" link instead.

The link contains a secret. Anyone with it can see what you are playing, and nothing else. If it
leaks, press **Make a new link**: the old link stops working at once.

## Streamlabs Desktop or OBS Studio

1. In your scene, add a source and pick **Browser Source**.
2. Paste the link into **URL**.
3. Set **Width** and **Height** to the size Settings shows for your style:

   | Style | Width | Height |
   |---|---|---|
   | Card | 420 | 110 |
   | Compact | 320 | 72 |
   | Minimal (one line of text) | 420 | 40 |

   With `scale=2` in the link, double both numbers.

## StreamElements

You do not need a custom widget. Either:

- add the link as a **Browser Source** in OBS or Streamlabs (as above), or
- in your StreamElements overlay editor, add a **Media / Website** (URL) element with the link
  and size it as in the table above.

## Link options

Settings writes these for you. You can also edit the link by hand:

| Option | Values | Default |
|---|---|---|
| `style` | `card`, `compact`, `minimal` | `card` |
| `theme` | `dark`, `light`, `glass` | `dark` |
| `progress` | `1` or `0` | `1` |
| `hidePaused` | `1` or `0` (otherwise it hides after 5 minutes paused) | `0` |
| `accent` | colour as hex without `#`, for example `ff5470` | the app's accent |
| `scale` | `0.25` to `4` | `1` |

The card also fades out after 5 minutes with no news from BOOTLEG (server off, nothing playing).

## Notes

- After updating BOOTLEG, rebuild the frontend (`npm run build`) and restart the server, so
  `/overlay` is served.
- The glass theme is semi-transparent but cannot blur your stream behind it: browser sources
  cannot see the scene below them.
- The overlay shows the device that is playing through BOOTLEG Connect (phone, laptop or the
  desktop app); nothing extra needs to run on the streaming PC.
