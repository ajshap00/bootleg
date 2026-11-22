# Sleep timer

Now Playing -> `More` -> `Sleep timer` row -> sheet with `15 min` etc, `End of track`, cancel. Indicator `aria-label="Sleep timer: mm:ss"` in Now Playing.

- Set 15 min shows indicator `Sleep timer: 15:00`; cancel removes it. Built, journey `listening` (mobile). Expiry/fade-out and End of track not driven (needs real minutes).
- Known gap: End of track sets crossfade to 0 and restores on teardown; closing the page while armed loses the persisted crossfade setting (engine suppress flag would fix it).
