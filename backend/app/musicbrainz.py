"""MusicBrainz client: the only module that calls it. Gated, retried, cached in SQLite for 7 days."""
from __future__ import annotations

import asyncio
import logging
import time
from collections import Counter
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import httpx

from . import external_cache
from . import unofficial_match as um

log = logging.getLogger("bootleg.musicbrainz")

BASE = "https://musicbrainz.org/ws/2/"
USER_AGENT = "Bootleg/1.0 ( self-hosted )"
GATE_SECONDS = 1.1
BACKOFF_SECONDS = 1.0
MAX_TRIES = 4
TTL = timedelta(days=7)
PAGE = 100
# Background work (warm-up, refreshes, genres) waits until no user call is queued and none was made
# for this long: a user's chain of calls is spaced by GATE_SECONDS, so it is not split.
FOREGROUND_QUIET = 3.0
BACKGROUND_POLL = 0.5


class MusicBrainzError(Exception):
    """MusicBrainz could not be reached or kept answering 5xx/429."""


@dataclass
class _Gate:
    loop: asyncio.AbstractEventLoop
    lock: asyncio.Lock
    foreground_waiting: int = 0
    last_foreground: float = float("-inf")


_gate_state: _Gate | None = None
_last_call = 0.0
_background: ContextVar[bool] = ContextVar("musicbrainz_background", default=False)


def _gate() -> _Gate:
    global _gate_state
    loop = asyncio.get_running_loop()
    if _gate_state is None or _gate_state.loop is not loop:
        _gate_state = _Gate(loop, asyncio.Lock())
    return _gate_state


@contextmanager
def background() -> Iterator[None]:
    """MusicBrainz calls made inside (and in tasks started inside) give way to user requests."""
    token = _background.set(True)
    try:
        yield
    finally:
        _background.reset(token)


async def _take_turn() -> None:
    """One call slot: at most one call per GATE_SECONDS for the whole process (MusicBrainz's limit)."""
    global _last_call
    gate = _gate()
    if not _background.get():
        gate.foreground_waiting += 1
        try:
            async with gate.lock:
                wait = GATE_SECONDS - (time.monotonic() - _last_call)
                if wait > 0:
                    await asyncio.sleep(wait)
                _last_call = time.monotonic()
        finally:
            gate.foreground_waiting -= 1
            gate.last_foreground = time.monotonic()
        return

    def busy() -> bool:
        return gate.foreground_waiting > 0 or time.monotonic() - gate.last_foreground < FOREGROUND_QUIET

    while True:
        while busy():
            await asyncio.sleep(BACKGROUND_POLL)
        async with gate.lock:
            if busy():
                continue
            wait = GATE_SECONDS - (time.monotonic() - _last_call)
            if wait > 0:
                await asyncio.sleep(wait)
            _last_call = time.monotonic()
            return


async def _fetch(client: httpx.AsyncClient, path: str, params: dict[str, Any]) -> dict[str, Any]:
    q = {**params, "fmt": "json"}
    for attempt in range(MAX_TRIES):
        await _take_turn()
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
    return external_cache.read_cache(key, TTL)


write_cache = external_cache.write_cache


async def _cached(key: str, make: Callable[[], Awaitable[Any]]) -> Any:
    """Cache hit, else make() and store the result (empty results included, failures not)."""
    hit = await external_cache.aread(key, TTL)
    if hit is not None:
        return hit["v"]
    value = await make()
    await external_cache.awrite(key, {"v": value})
    return value


# ---------------------------------------------------------------- public API

ARTIST_CACHE_VERSION = 2


async def find_artist(client: httpx.AsyncClient, name: str) -> str | None:
    """MBID for an artist name. Aliases count, so a name the artist no longer goes by still finds
    them ("Kanye West" is listed as "Ye")."""
    async def make() -> list[dict[str, Any]]:
        safe = name.replace("\\", " ").replace('"', " ")
        data = await _fetch(client, "artist", {"query": f'artist:"{safe}" OR alias:"{safe}"', "limit": 10})
        return [
            {"id": a.get("id"), "name": a.get("name"), "score": a.get("score"),
             "aliases": [x.get("name") for x in a.get("aliases") or [] if x.get("name")]}
            for a in data.get("artists", [])
        ]

    cands = await _cached(f"mb:artist:v{ARTIST_CACHE_VERSION}:{um.norm(name)}", make)
    return um.pick_artist(name, cands)


MIXTAPES_CACHE_VERSION = 2


async def _browse(client: httpx.AsyncClient, entity: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    offset = 0
    while True:
        d = await _fetch(client, entity, {**params, "limit": PAGE, "offset": offset})
        out += d.get(f"{entity}s", [])
        offset += PAGE
        if offset >= d.get(f"{entity}-count", 0):
            return out


LOOKUP_CACHE_VERSION = 1
LOOKUP_GROUPS_MAX = 25  # MusicBrainz lists at most this many release groups in an artist lookup


async def artist_lookup(client: httpx.AsyncClient, mbid: str) -> dict[str, Any]:
    """{"wikidata": "Q204018" or "", "groups": the artist's Mixtape/Street release groups, or None
    when the lookup's list may be cut at LOOKUP_GROUPS_MAX}. One call for both, in place of a
    url-rels lookup plus a release-group browse. Same groups as the browse, possibly in another
    order."""
    async def make() -> dict[str, Any]:
        d = await _fetch(client, f"artist/{mbid}", {"inc": "url-rels+release-groups", "type": "mixtape/street"})
        wikidata = ""
        for rel in d.get("relations", []):
            url = (rel.get("url") or {}).get("resource") or ""
            if rel.get("type") == "wikidata" and "/wiki/Q" in url:
                wikidata = url.rsplit("/", 1)[-1]
                break
        groups = d.get("release-groups") or []
        keep = ("id", "title", "primary-type", "first-release-date")
        return {"wikidata": wikidata,
                "groups": None if len(groups) >= LOOKUP_GROUPS_MAX else [{k: g.get(k) for k in keep} for g in groups]}

    return await _cached(f"mb:lookup:v{LOOKUP_CACHE_VERSION}:{mbid}", make)


async def list_mixtapes(client: httpx.AsyncClient, mbid: str) -> list[dict[str, Any]]:
    """The artist's mixtape/street release groups, each with the statuses of its releases
    (Official, Promotion, Bootleg, ...; "" when a release has none). Groups come from the artist
    lookup, or the release-group browse when the lookup's list may be cut (both: credited to the
    artist); statuses from the release browse, which alone would also return other artists' groups
    the artist merely appears on."""
    async def make() -> list[dict[str, Any]]:
        params = {"artist": mbid, "type": "mixtape/street"}
        groups = (await artist_lookup(client, mbid))["groups"]
        if groups is None:
            groups = await _browse(client, "release-group", params)
        statuses: dict[str, list[str]] = {}
        for r in await _browse(client, "release", {**params, "inc": "release-groups"}):
            seen = statuses.setdefault((r.get("release-group") or {}).get("id") or "", [])
            if (r.get("status") or "") not in seen:
                seen.append(r.get("status") or "")
        return [
            {"id": g["id"], "title": g.get("title") or "", "primary-type": g.get("primary-type"),
             "first-release-date": g.get("first-release-date") or "", "statuses": statuses.get(g["id"], [])}
            for g in groups
        ]

    return await _cached(f"mb:mixtapes:v{MIXTAPES_CACHE_VERSION}:{mbid}", make)


async def wikidata_id(client: httpx.AsyncClient, mbid: str) -> str | None:
    """The artist's Wikidata item ("Q204018") from its MusicBrainz URL relations."""
    return (await artist_lookup(client, mbid))["wikidata"] or None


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


EXTRA_CACHE_VERSION = 2


async def list_promo_groups(client: httpx.AsyncClient, mbid: str) -> list[dict[str, Any]]:
    """The artist's EP/album groups with a Promotion or Withdrawn release (free/promo projects such
    as J. Cole's "Any Given Sunday #1"), outside Mixtape/Street or not. Same shape as
    `list_mixtapes`, plus "secondary-types" and "promo": True. One browse, cached 7 days."""
    async def make() -> list[dict[str, Any]]:
        promo: dict[str, dict[str, Any]] = {}
        for r in await _browse(client, "release", {"artist": mbid, "type": "ep|album",
                                                   "status": "promotion|withdrawn", "inc": "release-groups"}):
            g = r.get("release-group") or {}
            if not g.get("id"):
                continue
            row = promo.setdefault(g["id"], {
                "id": g["id"], "title": g.get("title") or "", "primary-type": g.get("primary-type"),
                "secondary-types": g.get("secondary-types") or [],
                "first-release-date": g.get("first-release-date") or "", "statuses": [], "promo": True})
            if (r.get("status") or "") not in row["statuses"]:
                row["statuses"].append(r.get("status") or "")
        return list(promo.values())

    return await _cached(f"mb:promo:v{EXTRA_CACHE_VERSION}:{mbid}", make)


async def list_ep_groups(client: httpx.AsyncClient, mbid: str) -> list[dict[str, Any]]:
    """Every EP group of the artist (a series' other parts often lack a status), shaped like
    `list_promo_groups` with "promo": False. One browse, cached 7 days."""
    async def make() -> list[dict[str, Any]]:
        return [
            {"id": g["id"], "title": g.get("title") or "", "primary-type": g.get("primary-type"),
             "secondary-types": g.get("secondary-types") or [], "first-release-date": g.get("first-release-date") or "",
             "statuses": [], "promo": False}
            for g in await _browse(client, "release-group", {"artist": mbid, "type": "ep"})
        ]

    return await _cached(f"mb:eps:v{EXTRA_CACHE_VERSION}:{mbid}", make)


async def artist_genres(client: httpx.AsyncClient, mbid: str) -> dict[str, Any]:
    """The artist with its genres and tags (`inc=genres+tags`); not cached here: `genres.py`
    caches the picked genres for 30 days."""
    return await _fetch(client, f"artist/{mbid}", {"inc": "genres+tags"})
