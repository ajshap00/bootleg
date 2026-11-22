"""Lyrics: LRCLIB first (synced), then YT Music, else nothing."""
from __future__ import annotations

import re

import httpx

from . import schemas as s
from . import youtube_service

LRCLIB_URL = "https://lrclib.net/api/get"
_LRC_LINE = re.compile(r"^\s*((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)\s*(.*)$")
_LRC_TS = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")


def parse_lrc(text: str) -> list[s.LyricLine]:
    lines: list[s.LyricLine] = []
    for raw in text.splitlines():
        m = _LRC_LINE.match(raw)
        if not m:
            continue
        for mm, ss, frac in _LRC_TS.findall(m.group(1)):
            fraction = int(frac) / (10 ** len(frac)) if frac else 0.0
            lines.append(s.LyricLine(t=int(mm) * 60 + int(ss) + fraction, text=m.group(2).strip()))
    lines.sort(key=lambda l: l.t)
    return lines


async def from_lrclib(
    client: httpx.AsyncClient, title: str, artist: str, duration: float | None
) -> s.Lyrics | None:
    params: dict[str, str | int] = {"track_name": title, "artist_name": artist}
    if duration:
        params["duration"] = int(round(duration))
    try:
        resp = await client.get(LRCLIB_URL, params=params, headers={"User-Agent": "Bootleg/1.0"}, timeout=10)
    except httpx.HTTPError:
        return None
    if resp.status_code != 200:
        return None
    data = resp.json()
    synced = parse_lrc(data.get("syncedLyrics") or "") or None
    plain = data.get("plainLyrics") or None
    if not synced and not plain:
        return None
    return s.Lyrics(synced=synced, plain=plain, source="lrclib")


async def find_lyrics(
    client: httpx.AsyncClient,
    video_id: str | None,
    title: str | None,
    artist: str | None,
    duration: float | None,
) -> s.Lyrics | None:
    if title and artist:
        found = await from_lrclib(client, title, artist, duration)
        if found:
            return found
    if video_id:
        return await youtube_service.lyrics(video_id)
    return None
