"""Apple iTunes Search/Lookup API: the only module that calls it.

The official catalog for studio albums and singles (tracklists, track numbers, durations,
explicit flags, artwork). Free and keyless, about 20 requests a minute: a token bucket throttles
calls and every answer is cached in `ExternalCache` (album tracklists 30 days, artist album lists
1 day). Audio still comes from YouTube / SoundCloud: `itunes:<trackId>` tracks resolve on play.
"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import timedelta
from typing import Any

import httpx

from . import external_cache
from .db import run_db
from .unofficial_match import norm

log = logging.getLogger("bootleg.itunes")

BASE = "https://itunes.apple.com/"
COUNTRY = "US"  # the app has no region setting
USER_AGENT = "Bootleg/1.0 (self-hosted)"
TIMEOUT = 4.0
PREFIX = "itunes:"

ALBUM_TTL = timedelta(days=30)
TRACK_TTL = timedelta(days=30)
ARTIST_ID_TTL = timedelta(days=30)
ARTIST_ALBUMS_TTL = timedelta(days=1)
MAP_TTL = timedelta(days=1)  # YT album browseId -> Apple collection (or none)

# Token bucket: a burst of BURST calls, refilled at RATE per second (about 20 a minute).
BURST = 8
RATE = 20 / 60
MAX_WAIT = 6.0  # a caller that would wait longer for a token fails instead (callers are time-boxed anyway)


class ItunesError(Exception):
    """Apple could not be reached, answered an error, or the throttle is exhausted. Never cached."""


_http: tuple[asyncio.AbstractEventLoop, httpx.AsyncClient] | None = None
_bucket = {"tokens": float(BURST), "at": time.monotonic()}


def _client() -> httpx.AsyncClient:
    """One keep-alive client per event loop (tests run several loops)."""
    global _http
    loop = asyncio.get_running_loop()
    if _http is None or _http[0] is not loop:
        _http = (loop, httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT), headers={"User-Agent": USER_AGENT}))
    return _http[1]


async def _take_token() -> None:
    while True:
        now = time.monotonic()
        _bucket["tokens"] = min(BURST, _bucket["tokens"] + (now - _bucket["at"]) * RATE)
        _bucket["at"] = now
        if _bucket["tokens"] >= 1:
            _bucket["tokens"] -= 1
            return
        wait = (1 - _bucket["tokens"]) / RATE
        if wait > MAX_WAIT:
            raise ItunesError("Apple request budget exhausted")
        await asyncio.sleep(wait)


async def _get(path: str, params: dict[str, Any]) -> dict[str, Any]:
    await _take_token()
    try:
        resp = await _client().get(BASE + path, params={**params, "country": COUNTRY})
    except httpx.HTTPError as exc:
        raise ItunesError(f"Apple {path}: {exc}") from exc
    if resp.status_code != 200:
        if resp.status_code in (403, 429):  # throttled: stop asking for a while
            _bucket["tokens"] = -BURST
        raise ItunesError(f"Apple {path} answered {resp.status_code}")
    try:
        return resp.json()
    except ValueError as exc:
        raise ItunesError(f"Apple {path}: bad JSON") from exc


async def _cached(key: str, ttl: timedelta, make) -> Any:  # noqa: ANN001
    hit = await run_db(external_cache.read_cache, key, ttl)
    if hit is not None:
        return hit["v"]
    value = await make()
    await run_db(external_cache.write_cache, key, {"v": value})
    return value


# ---------------------------------------------------------------- row mapping

def artwork(url: str | None, size: int = 600) -> str | None:
    """Apple artwork at `size` px ("…/100x100bb.jpg" -> "…/600x600bb.jpg")."""
    if not url:
        return None
    return url.replace("100x100bb", f"{size}x{size}bb")


_KIND_SUFFIX = ((" - Single", "single"), (" - EP", "ep"))


def _album_row(r: dict[str, Any]) -> dict[str, Any]:
    """Shared catalog album row (see `catalog_merge`)."""
    title, kind = r.get("collectionName") or "", "album"
    for suffix, k in _KIND_SUFFIX:
        if title.endswith(suffix):
            title, kind = title[: -len(suffix)], k
    return {
        "id": f"{PREFIX}{r.get('collectionId')}",
        "title": title,
        "artist": r.get("artistName") or "",
        "artistId": str(r.get("artistId") or ""),
        "year": (r.get("releaseDate") or "")[:4] or None,
        "explicit": r.get("collectionExplicitness") == "explicit",
        "cleaned": r.get("collectionExplicitness") == "cleaned",
        "trackCount": int(r.get("trackCount") or 0),
        "art": artwork(r.get("artworkUrl100")),
        "kind": kind,
    }


def _track_row(r: dict[str, Any]) -> dict[str, Any]:
    """Shared catalog track row (see `catalog_merge`)."""
    return {
        "id": f"{PREFIX}{r.get('trackId')}",
        "title": r.get("trackName") or "",
        "artist": r.get("artistName") or "",
        "album": r.get("collectionName") or "",
        "albumId": f"{PREFIX}{r.get('collectionId')}",
        "disc": int(r.get("discNumber") or 1),
        "number": int(r.get("trackNumber") or 0),
        "duration": (r.get("trackTimeMillis") or 0) / 1000,
        "explicit": r.get("trackExplicitness") == "explicit",
        "isrc": r.get("isrc"),  # the public API usually omits it
    }


# ---------------------------------------------------------------- public API

async def artist_candidates(name: str) -> list[str]:
    """Apple artist ids whose name normalizes equal to `name`, most popular first (cached 30 days).
    Several artists can share a name ("Drake"): callers confirm one by album overlap."""
    key = norm(name)
    if not key:
        return []

    async def make() -> list[str]:
        d = await _get("search", {"term": name, "entity": "musicArtist", "limit": 10})
        return [str(r["artistId"]) for r in d.get("results", []) if r.get("artistId") and norm(r.get("artistName")) == key]

    return await _cached(f"itunes:artist:{key}", ARTIST_ID_TTL, make)


async def artist_albums(artist_id: str) -> list[dict[str, Any]]:
    """The artist's own collections (albums, singles, EPs; features and collaborations credited to
    another artist id dropped), cached 1 day. Apple caps the list at 200, so a missing title proves
    nothing."""
    async def make() -> list[dict[str, Any]]:
        d = await _get("lookup", {"id": artist_id, "entity": "album", "limit": 200})
        return [
            _album_row(r) for r in d.get("results", [])
            if r.get("wrapperType") == "collection" and str(r.get("artistId")) == str(artist_id)
        ]

    return await _cached(f"itunes:artist-albums:{artist_id}", ARTIST_ALBUMS_TTL, make)


async def album(collection_id: str) -> dict[str, Any] | None:
    """{"album": row, "tracks": [row, ...] in disc/track order} or None when Apple has no such
    collection. Cached 30 days; each track's metadata is also cached for resolve-on-play."""
    async def make() -> dict[str, Any] | None:
        d = await _get("lookup", {"id": collection_id, "entity": "song", "limit": 200})
        results = d.get("results", [])
        coll = next((r for r in results if r.get("wrapperType") == "collection"), None)
        if coll is None:
            return None
        tracks = sorted(
            (_track_row(r) for r in results if r.get("wrapperType") == "track" and r.get("kind") == "song"),
            key=lambda t: (t["disc"], t["number"]),
        )
        await run_db(external_cache.write_many, {f"itunes:track:{t['id'][len(PREFIX):]}": {"v": t} for t in tracks})
        return {"album": _album_row(coll), "tracks": tracks}

    return await _cached(f"itunes:album:{collection_id}", ALBUM_TTL, make)


async def track(track_id: str) -> dict[str, Any] | None:
    """One track's metadata (title, artist, album, duration), from the album cache or a lookup."""
    async def make() -> dict[str, Any] | None:
        d = await _get("lookup", {"id": track_id})
        row = next((r for r in d.get("results", []) if r.get("wrapperType") == "track"), None)
        return _track_row(row) if row else None

    return await _cached(f"itunes:track:{track_id}", TRACK_TTL, make)


def parse_id(value: str) -> str | None:
    """`itunes:<digits>` -> the digits, else None."""
    if not value.startswith(PREFIX):
        return None
    rest = value[len(PREFIX):]
    return rest if rest.isdigit() and len(rest) <= 15 else None
