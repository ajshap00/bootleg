"""Extra lyrics sources adapted from Lyrica (see LICENSE-LYRICA).

Each provider is `async fetch(client, title, artist, matches) -> Lyrics | None`.
`matches(title, artist, duration_seconds)` tells the provider whether a
candidate track is the song we asked for; providers never raise for network
or parse errors, they return None.
"""
from __future__ import annotations

from typing import Callable

BROWSER_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
Matcher = Callable[[str, str, float | None], bool]
