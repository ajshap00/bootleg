"""Genius public JSON (genius.com/api): the only module that calls it for discographies (lyrics.py
scrapes lyrics pages separately). An artist's projects and a project's tracklist, cached 7 days.

Used as corroboration for unofficial releases (a Genius project alone never lists a tape) and as a
source of fan-made album art in the free artwork search."""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import timedelta
from typing import Any

import httpx

from . import external_cache
from . import unofficial_match as um
from .db import run_db
from .lyrics_providers import BROWSER_UA

log = logging.getLogger("bootleg.genius")

BASE = "https://genius.com/api/"
TTL = timedelta(days=7)
CACHE_VERSION = 1
GATE_SECONDS = 0.5
CALL_SECONDS = 10.0
MAX_PAGES = 6  # 50 projects per page


class GeniusError(Exception):
    """Genius could not be reached or refused the request."""


_gate_state: tuple[asyncio.AbstractEventLoop, asyncio.Lock] | None = None
_last_call = 0.0


def _gate() -> asyncio.Lock:
    global _gate_state
    loop = asyncio.get_running_loop()
    if _gate_state is None or _gate_state[0] is not loop:
        _gate_state = (loop, asyncio.Lock())
    return _gate_state[1]


async def _get(client: httpx.AsyncClient, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    global _last_call
    async with _gate():
        wait = GATE_SECONDS - (time.monotonic() - _last_call)
        if wait > 0:
            await asyncio.sleep(wait)
        _last_call = time.monotonic()
    try:
        resp = await client.get(BASE + path, params=params, timeout=CALL_SECONDS,
                                headers={"User-Agent": BROWSER_UA, "Accept": "application/json"})
    except httpx.HTTPError as exc:
        raise GeniusError(f"transport error: {exc}") from exc
    if resp.status_code == 404:
        return {}
    if resp.status_code != 200:
        raise GeniusError(f"answered {resp.status_code}")
    try:
        return resp.json().get("response") or {}
    except ValueError as exc:
        raise GeniusError("not JSON") from exc


async def _cached(key: str, make) -> Any:  # noqa: ANN001
    hit = await run_db(external_cache.read_cache, key, TTL)
    if hit is not None:
        return hit["v"]
    value = await make()
    await run_db(external_cache.write_cache, key, {"v": value})
    return value


def _year(album: dict[str, Any]) -> str | None:
    y = (album.get("release_date_components") or {}).get("year")
    return str(y) if y else None


def project(album: dict[str, Any]) -> dict[str, Any]:
    return {"id": album.get("id"), "title": album.get("name") or "", "year": _year(album),
            "artist": (album.get("artist") or {}).get("name") or "", "cover": album.get("cover_art_url") or ""}


async def search_albums(client: httpx.AsyncClient, query: str) -> list[dict[str, Any]]:
    """The raw album hits of a Genius album search (uncached: callers cache what they keep)."""
    found = await _get(client, "search/album", {"q": query})
    return [h.get("result") or {} for sec in found.get("sections") or [] for h in sec.get("hits") or []]


async def artist_projects(client: httpx.AsyncClient, name: str) -> list[dict[str, Any]]:
    """The projects ("albums") on the Genius page of the artist whose name matches exactly, [] when none."""
    async def make() -> list[dict[str, Any]]:
        found = await _get(client, "search/multi", {"q": name})
        artist_id = next((h.get("result", {}).get("id") for sec in found.get("sections") or []
                          if sec.get("type") == "artist" for h in sec.get("hits") or []
                          if um.norm(h.get("result", {}).get("name")) == um.norm(name)), None)
        if not artist_id:
            return []
        out: list[dict[str, Any]] = []
        page: int | None = 1
        while page and page <= MAX_PAGES:
            d = await _get(client, f"artists/{artist_id}/albums", {"page": page, "per_page": 50})
            out += [project(a) for a in d.get("albums") or []]
            page = d.get("next_page")
        return out

    return await _cached(f"genius:projects:v{CACHE_VERSION}:{um.norm(name)}", make)


async def album(client: httpx.AsyncClient, album_id: int) -> dict[str, Any]:
    """{id, title, year, artist, cover, tracks: [title]} ({} when Genius does not know it)."""
    async def make() -> dict[str, Any]:
        info = (await _get(client, f"albums/{album_id}")).get("album")
        if not info:
            return {}
        tracks: list[str] = []
        page: int | None = 1
        while page and page <= MAX_PAGES:
            d = await _get(client, f"albums/{album_id}/tracks", {"page": page, "per_page": 50})
            tracks += [(t.get("song") or {}).get("title") or "" for t in d.get("tracks") or []]
            page = d.get("next_page")
        return {**project(info), "tracks": [t for t in tracks if t]}

    return await _cached(f"genius:album:v{CACHE_VERSION}:{album_id}", make)
