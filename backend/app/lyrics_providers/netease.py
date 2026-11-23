# Adapted from Lyrica (https://github.com/Wilooper/Lyrica), MIT License
# Upstream: src/sources/netease_fetcher.py, which wraps syncedlyrics
# (https://github.com/rtcq/syncedlyrics, MIT License, (c) 2022 Momo):
# syncedlyrics/providers/netease.py — endpoints and the session cookie are from there.
#
# Changes from upstream: async httpx on the app's shared client (the cookie is
# sent per request, never stored on the shared client); strict title/artist/
# duration match instead of rapidfuzz scoring; leading credit lines
# ("作词 : ...") are dropped; returns our Lyrics schema.
from __future__ import annotations

import re

import httpx

from .. import schemas as s
from . import BROWSER_UA, Matcher
from .lrc import parse_lrc

SEARCH_URL = "https://music.163.com/api/search/pc"
LYRIC_URL = "https://music.163.com/api/song/lyric"
# Without a session cookie the search answers code -462 ("bind a phone").
COOKIE = (
    "NMTID=00OAVK3xqDG726ITU6jopU6jF2yMk0AAAGCO8l1BA; JSESSIONID-WYYY=8KQo11YK2GZP45RMlz8Kn80vHZ9%2FGvwzRKQXXy0iQoFKycWdBlQjbfT0MJrFa6hwRfmpfBYKeHliUPH287JC3hNW99WQjrh9b9RmKT%2Fg1Exc2VwHZcsqi7ITxQgfEiee50po28x5xTTZXKoP%2FRMctN2jpDeg57kdZrXz%2FD%2FWghb%5C4DuZ%3A1659124633932; _iuqxldmzr_=32; _ntes_nnid=0db6667097883aa9596ecfe7f188c3ec,1659122833973; _ntes_nuid=0db6667097883aa9596ecfe7f188c3ec; WNMCID=xygast.1659122837568.01.0; WEVNSM=1.0.0; WM_NI=CwbjWAFbcIzPX3dsLP%2F52VB%2Bxr572gmqAYwvN9KU5X5f1nRzBYl0SNf%2BV9FTmmYZy%2FoJLADaZS0Q8TrKfNSBNOt0HLB8rRJh9DsvMOT7%2BCGCQLbvlWAcJBJeXb1P8yZ3RHA%3D; WM_NIKE=9ca17ae2e6ffcda170e2e6ee90c65b85ae87b9aa5483ef8ab3d14a939e9a83c459959caeadce47e991fbaee82af0fea7c3b92a81a9ae8bd64b86beadaaf95c9cedac94cf5cedebfeb7c121bcaefbd8b16dafaf8fbaf67e8ee785b6b854f7baff8fd1728287a4d1d246a6f59adac560afb397bbfc25ad9684a2c76b9a8d00b2bb60b295aaafd24a8e91bcd1cb4882e8beb3c964fb9cbd97d04598e9e5a4c6499394ae97ef5d83bd86a3c96f9cbeffb1bb739aed9ea9c437e2a3; WM_TID=AAkRFnl03RdABEBEQFOBWHCPOeMra4IL; playerid=94262567"
)
HEADERS = {"User-Agent": BROWSER_UA, "Referer": "https://music.163.com/", "Cookie": COOKIE}
_CREDIT_RE = re.compile(
    r"^\s*(?:作词|作曲|编曲|制作人|词|曲|监制|混音|母带|和声|录音|出品|"
    r"lyrics?|lyricist|composer|producer|arranger)\s*[:：]",
    re.IGNORECASE,
)
_NO_LYRICS_RE = re.compile(r"纯音乐|暂无歌词")


async def fetch(client: httpx.AsyncClient, title: str, artist: str, matches: Matcher) -> s.Lyrics | None:
    try:
        resp = await client.get(
            SEARCH_URL,
            params={"limit": 10, "type": 1, "offset": 0, "s": f"{title} {artist}"},
            headers=HEADERS,
            timeout=6,
        )
        if resp.status_code != 200:
            return None
        songs = (resp.json().get("result") or {}).get("songs") or []
        song_id = None
        for song in songs:
            artists = song.get("artists") or [{}]
            ms = song.get("duration")
            duration = ms / 1000 if isinstance(ms, (int, float)) and ms > 0 else None
            if matches(song.get("name") or "", artists[0].get("name") or "", duration):
                song_id = song.get("id")
                break
        if not song_id:
            return None
        resp = await client.get(LYRIC_URL, params={"id": song_id, "lv": 1}, headers=HEADERS, timeout=6)
        if resp.status_code != 200:
            return None
        lrc = (resp.json().get("lrc") or {}).get("lyric") or ""
    except (httpx.HTTPError, ValueError, AttributeError, TypeError):
        return None
    return lyrics_from_lrc(lrc)


def lyrics_from_lrc(lrc: str) -> s.Lyrics | None:
    if not lrc.strip() or _NO_LYRICS_RE.search(lrc[:200]):
        return None
    synced = parse_lrc(lrc)
    if synced:
        while synced and (not synced[0].text or _CREDIT_RE.match(synced[0].text)):
            synced.pop(0)
        if not synced:
            return None
        plain = "\n".join(l.text for l in synced).strip()
        return s.Lyrics(synced=synced, plain=plain or None, source="netease")
    lines = [l.strip() for l in lrc.splitlines()]
    while lines and (not lines[0] or _CREDIT_RE.match(lines[0])):
        lines.pop(0)
    plain = "\n".join(lines).strip()
    return s.Lyrics(plain=plain, source="netease") if plain else None
