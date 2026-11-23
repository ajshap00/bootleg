"""MusicBrainz client: the only module that calls it. Gated, retried, cached in SQLite for 7 days."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from sqlmodel import Session

from . import unofficial_match as um
from .db import get_engine
from .models import ExternalCache, utcnow

log = logging.getLogger("bootleg.musicbrainz")

BASE = "https://musicbrainz.org/ws/2/"
USER_AGENT = "Bootleg/1.0 ( self-hosted )"
GATE_SECONDS = 1.1
BACKOFF_SECONDS = 1.0
MAX_TRIES = 4
TTL = timedelta(days=7)
PAGE = 100


class MusicBrainzError(Exception):
    """MusicBrainz could not be reached or kept answering 5xx/429."""


_gate_state: tuple[asyncio.AbstractEventLoop, asyncio.Lock] | None = None
_last_call = 0.0


def _gate() -> asyncio.Lock:
    global _gate_state
    loop = asyncio.get_running_loop()
    if _gate_state is None or _gate_state[0] is not loop:
        _gate_state = (loop, asyncio.Lock())
    return _gate_state[1]


async def _fetch(client: httpx.AsyncClient, path: str, params: dict[str, Any]) -> dict[str, Any]:
    global _last_call
    q = {**params, "fmt": "json"}
    for attempt in range(MAX_TRIES):
        async with _gate():
            wait = GATE_SECONDS - (time.monotonic() - _last_call)
            if wait > 0:
                await asyncio.sleep(wait)
            _last_call = time.monotonic()
        try:
            resp = await client.get(BASE + path, params=q, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        except httpx.HTTPError as exc:
            log.warning("MusicBrainz %s transport error: %s", path, exc)
            resp = None
        if resp is not None:
            if resp.status_code == 404:
                return {}
            if resp.status_code < 400:
                return resp.json()
            if resp.status_code not in (429, 500, 502, 503, 504):
                raise MusicBrainzError(f"MusicBrainz answered {resp.status_code}")
        if attempt < MAX_TRIES - 1:
            await asyncio.sleep(BACKOFF_SECONDS * 2 ** attempt)
    raise MusicBrainzError("MusicBrainz is unavailable")


def read_cache(key: str) -> Any | None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        if row is None:
            return None
        fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) - fetched > TTL:
            return None
        return json.loads(row.value_json)


def write_cache(key: str, value: Any) -> None:
    with Session(get_engine()) as session:
        session.merge(ExternalCache(key=key, value_json=json.dumps(value), fetched_at=utcnow()))
        session.commit()


async def _cached(key: str, make: Callable[[], Awaitable[Any]]) -> Any:
    """Cache hit, else make() and store the result (empty results included, failures not)."""
    hit = read_cache(key)
    if hit is not None:
        return hit["v"]
    value = await make()
    write_cache(key, {"v": value})
    return value


# ---------------------------------------------------------------- public API

async def find_artist(client: httpx.AsyncClient, name: str) -> str | None:
    async def make() -> list[dict[str, Any]]:
        safe = name.replace("\\", " ").replace('"', " ")
        data = await _fetch(client, "artist", {"query": f'artist:"{safe}"', "limit": 10})
        return [{"id": a.get("id"), "name": a.get("name"), "score": a.get("score")} for a in data.get("artists", [])]

    cands = await _cached(f"mb:artist:{um.norm(name)}", make)
    return um.pick_artist(name, cands)


async def list_mixtapes(client: httpx.AsyncClient, mbid: str) -> list[dict[str, Any]]:
    async def make() -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        offset = 0
        while True:
            d = await _fetch(client, "release-group", {"artist": mbid, "type": "mixtape/street", "limit": PAGE, "offset": offset})
            out += [
                {"id": r["id"], "title": r.get("title") or "", "primary-type": r.get("primary-type"),
                 "first-release-date": r.get("first-release-date") or ""}
                for r in d.get("release-groups", [])
            ]
            offset += PAGE
            if offset >= d.get("release-group-count", 0):
                return out

    return await _cached(f"mb:mixtapes:{mbid}", make)


async def release_group(client: httpx.AsyncClient, rgid: str) -> dict[str, Any]:
    """{title, artist, year} ({} when MusicBrainz does not know the group)."""
    async def make() -> dict[str, Any]:
        d = await _fetch(client, f"release-group/{rgid}", {"inc": "artists"})
        if not d:
            return {}
        credit = d.get("artist-credit") or []
        artist = (credit[0].get("artist", {}).get("name") or credit[0].get("name")) if credit else ""
        return {"title": d.get("title") or "", "artist": artist or "", "year": (d.get("first-release-date") or "")[:4] or None}

    return await _cached(f"mb:rg:{rgid}", make)


async def tracklist(client: httpx.AsyncClient, rgid: str) -> list[dict[str, Any]]:
    """[{title, length}] (seconds, 0 unknown) of the release with the most common track count."""
    async def make() -> list[dict[str, Any]]:
        d = await _fetch(client, "release", {"release-group": rgid, "inc": "recordings", "limit": PAGE})
        rels = [r for r in d.get("releases", []) if r.get("media")]
        if not rels:
            return []
        counts = [sum(m.get("track-count", 0) for m in r["media"]) for r in rels]
        mode = Counter(counts).most_common(1)[0][0]
        best = sorted(
            (r for r, c in zip(rels, counts) if c == mode),
            key=lambda r: (r.get("status") != "Official", r.get("date") or "9999"),
        )[0]
        return [
            {"title": t.get("title") or "", "length": (t.get("length") or 0) / 1000}
            for m in best["media"] for t in m.get("tracks", [])
        ]

    return await _cached(f"mb:tracks:{rgid}", make)
