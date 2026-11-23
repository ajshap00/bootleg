# Adapted from Lyrica (https://github.com/Wilooper/Lyrica), MIT License
# Upstream: src/sources/lrcmux_fetcher.py
#
# Changes from upstream: uses the app's shared httpx client instead of a
# per-call client and proxy manager; no `sources=musixmatch` filter (the API
# now answers 400 for it, and the unfiltered lookup is served from Deezer);
# validates the returned track against the requested song; returns our Lyrics
# schema with line-level timing only. The API also offers word-level timing
# (`level=word` -> `lines[].words[]` with start/end ms), not used yet.
from __future__ import annotations

import httpx

from .. import schemas as s
from . import BROWSER_UA, Matcher

LRCMUX_URL = "https://api.lrcmux.dev/get"


async def fetch(client: httpx.AsyncClient, title: str, artist: str, matches: Matcher) -> s.Lyrics | None:
    params = {"artist": artist, "title": title, "format": "json", "level": "line"}
    try:
        resp = await client.get(LRCMUX_URL, params=params, headers={"User-Agent": BROWSER_UA}, timeout=6)
        if resp.status_code != 200:
            return None
        data = resp.json()
    except (httpx.HTTPError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    track = data.get("track") or {}
    duration = track.get("duration")
    if not matches(
        track.get("title") or "",
        track.get("artist") or "",
        float(duration) if isinstance(duration, (int, float)) and duration > 0 else None,
    ):
        return None

    synced: list[s.LyricLine] = []
    plain_lines: list[str] = []
    for line in data.get("lines") or []:
        if not isinstance(line, dict):
            continue
        text = (line.get("text") or "").strip()
        plain_lines.append(text)
        start = line.get("start")
        if isinstance(start, (int, float)):
            synced.append(s.LyricLine(t=start / 1000, text=text))
    plain = "\n".join(plain_lines).strip() or None
    if not plain:
        return None
    synced.sort(key=lambda l: l.t)
    return s.Lyrics(synced=synced or None, plain=plain, source="lrcmux")
