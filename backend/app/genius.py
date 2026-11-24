"""Genius public JSON (genius.com/api): the only module that calls it for discographies (lyrics.py
scrapes lyrics pages separately). An artist's projects and a project's tracklist, cached 7 days.

Used as corroboration for unofficial releases (a Genius project alone never lists a tape), as a
source of fan-made album art in the free artwork search, and for song credits (Now Playing)."""
from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import timedelta
from typing import Any

import httpx

from . import external_cache, lyrics, titles
from . import unofficial_match as um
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
    hit = await external_cache.aread(key, TTL)
    if hit is not None:
        return hit["v"]
    value = await make()
    await external_cache.awrite(key, {"v": value})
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


# ---- song credits ----

CREDITS_CACHE_VERSION = 1
# Custom credit roles that name someone heard on the record (Genius also lists label, publisher,
# engineers and the video crew there, which are not performers).
_PERFORMER_ROLE = re.compile(
    r"\b(?:vocals?|rap|choir|guitars?|bass|drums|percussion|keys|keyboards?|piano|organ|synth(?:esizer)?s?|"
    r"strings|violins?|viola|cello|horns?|trumpet|trombone|saxophone|sax|flute|harp|turntables|scratches)\b",
    re.IGNORECASE,
)


# Parts of a title that only credit people or tag the release: "(with SZA)", "[feat. X]",
# " - From "Black Panther"", "(Official Video)", "[Explicit]". A version ("(Remix)", "(Live)") stays,
# so a remix never takes the original's credits.
_CREDIT_GROUP = re.compile(
    r"\s*[(\[{]\s*(?:feat\.?|ft\.?|featuring|with|prod\.?(?:\s+by)?|produced\s+by)\s[^)\]}]*[)\]}]", re.IGNORECASE)
_TAG_GROUP = re.compile(r"\s*[(\[{]\s*(?:explicit|clean|official\b[^)\]}]*|lyrics?|audio|video)\s*[)\]}]", re.IGNORECASE)
_TAIL = re.compile(r"\s+(?:[-\u2013\u2014]\s+(?:from|feat\.?|ft\.?|with)\b|(?:feat\.?|ft\.?|featuring)\s).*$", re.IGNORECASE)


def song_title(title: str) -> str:
    """The song name alone, for searching Genius and comparing titles."""
    text = _TAIL.sub("", _TAG_GROUP.sub(" ", _CREDIT_GROUP.sub(" ", title)))
    return re.sub(r"\s+", " ", text).strip() or title.strip()


def _title_key(title: str) -> str:
    return lyrics._norm(song_title(title))


# "Vocal Producer", "Drum Programming", "String Arrangement", "Video Director": studio and video
# work, not performing.
_NOT_PERFORMER = re.compile(r"engineer|producer|program|arrang|mix|edit|video|record", re.IGNORECASE)


def _spaceless(text: str) -> str:
    return lyrics._norm(text).replace(" ", "")


def _names(people: list[dict[str, Any]] | None) -> list[str]:
    return [n for n in ((p or {}).get("name") or "" for p in people or []) if n]


def _song_matches(hit: dict[str, Any], title: str, artist: str) -> bool:
    """Same title after feat./official noise is removed, and our primary artist is one of the
    song's primary artists (featured artists never count: their songs are not ours)."""
    if _title_key(hit.get("title") or "") != _title_key(title):
        return False
    ours = {_spaceless(a) for a in (artist, titles.primary_artist(artist), lyrics._primary_artist_raw(artist))}
    theirs = {_spaceless(n) for n in _names(hit.get("primary_artists"))}
    theirs.add(_spaceless((hit.get("primary_artist") or {}).get("name") or ""))
    return bool((ours & theirs) - {""})


def _add(group: dict[str, list[str]], name: str, role: str) -> None:
    roles = group.setdefault(name, [])
    if role not in roles:
        roles.append(role)


def credits_from_song(song: dict[str, Any]) -> dict[str, Any]:
    """{performers, writers, producers: [{name, roles}]} from a Genius songs/{id} answer."""
    performers: dict[str, list[str]] = {}
    for name in _names(song.get("primary_artists")) or _names([song.get("primary_artist") or {}]):
        _add(performers, name, "Main artist")
    for name in _names(song.get("featured_artists")):
        _add(performers, name, "Featured artist")
    custom = [p for p in song.get("custom_performances") or []
              if _PERFORMER_ROLE.search(label := (p.get("label") or "").strip()) and not _NOT_PERFORMER.search(label)]
    custom.sort(key=lambda p: "vocal" not in (p.get("label") or "").lower())  # voices first, then players
    for perf in custom:
        label = (perf.get("label") or "").strip()
        if label:
            for name in _names(perf.get("artists")):
                _add(performers, name, label)
    writers: dict[str, list[str]] = {}
    for name in _names(song.get("writer_artists")):
        _add(writers, name, "Writer")
    producers: dict[str, list[str]] = {}
    for name in _names(song.get("producer_artists")):
        _add(producers, name, "Producer")

    def out(group: dict[str, list[str]]) -> list[dict[str, Any]]:
        return [{"name": n, "roles": r} for n, r in group.items()]

    return {"performers": out(performers), "writers": out(writers), "producers": out(producers),
            "url": song.get("url") or None}


async def song_credits(client: httpx.AsyncClient, title: str, artist: str) -> dict[str, Any]:
    """Credits of the Genius song that confidently matches title and primary artist, {} when none
    does (wrong credits are worse than none). Cached 7 days, misses included; GeniusError escapes
    uncached."""
    clean = song_title(title)
    query_artist = lyrics._primary_artist_raw(artist)

    async def make() -> dict[str, Any]:
        found = await _get(client, "search/multi", {"q": f"{query_artist} {clean}"})
        hit = next((h.get("result") or {} for sec in found.get("sections") or [] for h in sec.get("hits") or []
                    if (h.get("type") == "song" or (h.get("result") or {}).get("_type") == "song")
                    and _song_matches(h.get("result") or {}, title, artist)), None)
        if not hit or not hit.get("id"):
            return {}
        song = (await _get(client, f"songs/{int(hit['id'])}")).get("song")
        return credits_from_song(song) if song else {}

    key = f"genius:credits:v{CREDITS_CACHE_VERSION}:{_title_key(title)}:{_spaceless(artist)}"
    return await _cached(key, make)
