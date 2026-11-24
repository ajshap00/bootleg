"""Spotify Web API catalog: the only module that calls api.spotify.com / accounts.spotify.com.

Primary source for official albums and singles (tracklists, track numbers, durations, explicit
flags, artwork, ISRCs); Apple iTunes (`itunes.py`) is the fallback. Client-credentials auth with
SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET (backend/.env); without them every call raises
`SpotifyError` at once and callers fall back silently. Development-mode apps get `limit` <= 10
on search and artist albums and no batch track endpoint, so ISRCs come from single-track lookups,
fetched lazily for tracks that need resolving. Answers are cached in `ExternalCache`: albums and
tracks 30 days, artist album lists 1 day. Audio still comes from YouTube / SoundCloud: catalog
tracks are `spotify:<trackId>` and resolve on play like imported Spotify tracks.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import re
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import timedelta
from typing import Any

import httpx

from . import external_cache
from .config import settings
from .db import run_db
from .unofficial_match import norm

log = logging.getLogger("bootleg.spotify")

API = "https://api.spotify.com/v1/"
TOKEN_URL = "https://accounts.spotify.com/api/token"
MARKET = "US"
TIMEOUT = 4.0
PREFIX = "spotify:"
PAGE = 10  # development-mode cap for search and artist albums
CONCURRENCY = 4
MAX_RETRY_AFTER = 3.0  # a longer Retry-After fails the call and pauses Spotify until then
ID_RE = re.compile(r"[A-Za-z0-9]{22}")

ALBUM_TTL = timedelta(days=30)
TRACK_TTL = timedelta(days=30)
ARTIST_ID_TTL = timedelta(days=30)
ARTIST_ALBUMS_TTL = timedelta(days=1)


class SpotifyError(Exception):
    """Spotify is not configured, unreachable, rate limited or answered an error. Never cached."""


class SpotifyPaused(SpotifyError):
    """Spotify rate limited this app: every call fails at once until the Retry-After has passed."""


_state: dict[str, Any] = {"loop": None, "http": None, "sem": None, "lock": None}
_token: dict[str, Any] = {"value": None, "expires": 0.0}
_paused_until = 0.0  # monotonic
# A long Retry-After is stored as wall-clock time, so a restart keeps waiting instead of calling again.
PAUSE_KEY = "spotify:paused-until"
PAUSE_TTL = timedelta(days=30)
_pause_loaded = False
# Calls made inside `background()` (`spotify_enrich`) skip while a user request ran within
# USER_GRACE seconds, are never retried, and any 429 holds them back for at least BACKGROUND_MIN_PAUSE.
USER_GRACE = 10.0
BACKGROUND_MIN_PAUSE = 15 * 60.0
_last_user_call = -1e9
_background_paused_until = 0.0
_background: ContextVar[bool] = ContextVar("spotify_background", default=False)


@contextmanager
def background() -> Iterator[None]:
    """Spotify calls inside are a background job's: they yield to users and stop on any 429."""
    token = _background.set(True)
    try:
        yield
    finally:
        _background.reset(token)


def enabled() -> bool:
    return bool(settings.spotify_client_id and settings.spotify_client_secret)


def _loop_state() -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    if _state["loop"] is not loop:
        _state.update(loop=loop, http=httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT)),
                      sem=asyncio.Semaphore(CONCURRENCY), lock=asyncio.Lock())
    return _state


async def _access_token(force: bool = False) -> str:
    st = _loop_state()
    async with st["lock"]:
        if not force and _token["value"] and time.monotonic() < _token["expires"]:
            return _token["value"]
        basic = base64.b64encode(f"{settings.spotify_client_id}:{settings.spotify_client_secret}".encode()).decode()
        try:
            resp = await st["http"].post(
                TOKEN_URL, data={"grant_type": "client_credentials"}, headers={"Authorization": f"Basic {basic}"})
        except httpx.HTTPError as exc:
            raise SpotifyError(f"token request failed: {type(exc).__name__}") from exc
        if resp.status_code != 200:
            raise SpotifyError(f"token request answered {resp.status_code}")
        data = resp.json()
        _token["value"] = data["access_token"]
        _token["expires"] = time.monotonic() + max(60, int(data.get("expires_in") or 3600) - 60)
        return _token["value"]


def paused_for() -> float:
    """Seconds left of a rate-limit pause (0 when none)."""
    return max(0.0, _paused_until - time.monotonic())


def limited_for() -> float:
    """Seconds before background callers may call Spotify again after a rate limit (0 when none)."""
    now = time.monotonic()
    return max(0.0, _paused_until - now, _background_paused_until - now)


def background_paused_for() -> float:
    """`limited_for`, or the rest of the grace period after a user request."""
    return max(limited_for(), _last_user_call + USER_GRACE - time.monotonic())


def _pause(seconds: float, path: str) -> None:
    """Pause every Spotify call for `seconds` and remember it across restarts."""
    global _paused_until
    _paused_until = max(_paused_until, time.monotonic() + seconds)
    log.warning("Spotify rate limited (%s): Retry-After %.0f s, pausing every Spotify call until then", path, seconds)
    try:
        external_cache.write_cache(PAUSE_KEY, {"until": time.time() + seconds})
    except Exception as exc:  # noqa: BLE001 - the in-memory pause still holds
        log.warning("could not store the Spotify pause: %s", exc)


async def load_pause() -> None:
    """Once per process: pick up a pause a previous run stored."""
    global _pause_loaded, _paused_until
    if _pause_loaded:
        return
    _pause_loaded = True
    try:
        hit = await run_db(external_cache.read_cache, PAUSE_KEY, PAUSE_TTL)
    except Exception as exc:  # noqa: BLE001 - no stored pause then
        log.warning("could not read the stored Spotify pause: %s", exc)
        return
    left = float((hit or {}).get("until") or 0) - time.time()
    if left > 0:
        _paused_until = max(_paused_until, time.monotonic() + left)
        log.info("Spotify still rate limited from an earlier run: %.0f s left", left)


async def _get(path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    global _last_user_call, _background_paused_until
    background = _background.get()
    if not enabled():
        raise SpotifyError("Spotify is not configured")
    await load_pause()
    if time.monotonic() < _paused_until:
        raise SpotifyPaused("Spotify rate limit: paused")
    if background and background_paused_for() > 0:
        raise SpotifyPaused("Spotify: background calls wait (user request or rate limit)")
    if not background:
        _last_user_call = time.monotonic()
    st = _loop_state()
    q = {**(params or {}), "market": MARKET}
    refreshed = waited = False
    async with st["sem"]:
        while True:
            token = await _access_token()
            try:
                resp = await st["http"].get(API + path, params=q, headers={"Authorization": f"Bearer {token}"})
            except httpx.HTTPError as exc:
                raise SpotifyError(f"Spotify {path}: {type(exc).__name__}") from exc
            if resp.status_code == 200:
                return resp.json()
            if resp.status_code == 401 and not refreshed:
                refreshed = True
                await _access_token(force=True)
                continue
            if resp.status_code == 429:
                try:
                    wait = float(resp.headers.get("Retry-After") or 1)
                except ValueError:
                    wait = 1.0
                if background:  # never retried: back off for a long while
                    _background_paused_until = time.monotonic() + max(wait, BACKGROUND_MIN_PAUSE)
                    if wait > MAX_RETRY_AFTER:
                        await run_db(_pause, wait, path)
                    log.warning("Spotify rate limited a background call (%s): Retry-After %.0f s", path, wait)
                    raise SpotifyPaused(f"Spotify {path} answered 429")
                if wait <= MAX_RETRY_AFTER and not waited:
                    waited = True
                    await asyncio.sleep(wait)
                    continue
                await run_db(_pause, wait, path)
                raise SpotifyPaused(f"Spotify {path} answered 429")
            if resp.status_code == 404:
                return {}
            raise SpotifyError(f"Spotify {path} answered {resp.status_code}")


async def _cached(key: str, ttl: timedelta, make) -> Any:  # noqa: ANN001
    hit = await run_db(external_cache.read_cache, key, ttl)
    if hit is not None:
        return hit["v"]
    value = await make()
    await run_db(external_cache.write_cache, key, {"v": value})
    return value


# ---------------------------------------------------------------- row mapping

def _art(images: list[dict[str, Any]] | None) -> str | None:
    """The largest image (Spotify lists 640, 300, 64)."""
    if not images:
        return None
    return max(images, key=lambda i: i.get("width") or 0).get("url")


def _album_row(a: dict[str, Any], explicit: bool | None = None) -> dict[str, Any]:
    """Shared catalog album row (see `catalog_merge`)."""
    arts = a.get("artists") or []
    kind = a.get("album_type") or "album"
    if kind == "single" and int(a.get("total_tracks") or 0) >= 4:
        kind = "ep"  # Spotify calls EPs singles
    return {
        "id": f"{PREFIX}{a.get('id')}",
        "title": a.get("name") or "",
        "artist": ", ".join(x.get("name") or "" for x in arts),
        "artistId": arts[0].get("id") if arts else "",
        "year": (a.get("release_date") or "")[:4] or None,
        "explicit": explicit,  # unknown in list answers; the market already picks one edition
        "cleaned": False,
        "trackCount": int(a.get("total_tracks") or 0),
        "art": _art(a.get("images")),
        "kind": kind,
    }


def _track_row(t: dict[str, Any], album: dict[str, Any]) -> dict[str, Any]:
    """Shared catalog track row (see `catalog_merge`)."""
    return {
        "id": f"{PREFIX}{t.get('id')}",
        "title": t.get("name") or "",
        "artist": ", ".join(x.get("name") or "" for x in t.get("artists") or []),
        "album": album.get("name") or "",
        "albumId": f"{PREFIX}{album.get('id')}",
        "disc": int(t.get("disc_number") or 1),
        "number": int(t.get("track_number") or 0),
        "duration": (t.get("duration_ms") or 0) / 1000,
        "explicit": bool(t.get("explicit")),
        "isrc": (t.get("external_ids") or {}).get("isrc"),
    }


# ---------------------------------------------------------------- public API

async def artist_candidates(name: str) -> list[str]:
    """Spotify artist ids whose name normalizes equal to `name`, most popular first (cached 30 days)."""
    key = norm(name)
    if not key:
        return []

    async def make() -> list[str]:
        d = await _get("search", {"q": name, "type": "artist", "limit": PAGE})
        items = (d.get("artists") or {}).get("items") or []
        return [a["id"] for a in items if a.get("id") and norm(a.get("name")) == key]

    return await _cached(f"spcat:artist:{key}", ARTIST_ID_TTL, make)


async def artist_albums(artist_id: str) -> list[dict[str, Any]]:
    """The artist's own albums and singles (no compilations, no appearances), cached 1 day."""
    async def make() -> list[dict[str, Any]]:
        params = {"include_groups": "album,single", "limit": PAGE}
        first = await _get(f"artists/{artist_id}/albums", {**params, "offset": 0})
        total = int(first.get("total") or 0)
        rest = await asyncio.gather(*(
            _get(f"artists/{artist_id}/albums", {**params, "offset": off}) for off in range(PAGE, min(total, 200), PAGE)
        ))
        items = [a for page in (first, *rest) for a in page.get("items") or []]
        return [_album_row(a) for a in items if a.get("id") and a.get("album_type") != "compilation"]

    return await _cached(f"spcat:artist-albums:{artist_id}", ARTIST_ALBUMS_TTL, make)


async def artist_recent(artist_id: str) -> list[dict[str, Any]]:
    """The artist's newest albums and singles with exact dates (`"date"`: YYYY-MM-DD), cached 1 day.
    First page of each group only: Spotify lists a group newest first. Rows without a day-precision
    release date are dropped."""
    async def make() -> list[dict[str, Any]]:
        pages = await asyncio.gather(*(
            _get(f"artists/{artist_id}/albums", {"include_groups": group, "limit": PAGE, "offset": 0})
            for group in ("album", "single")
        ))
        return [
            {**_album_row(a), "date": a["release_date"]}
            for page in pages for a in page.get("items") or []
            if a.get("id") and a.get("album_type") != "compilation"
            and a.get("release_date_precision") == "day" and a.get("release_date")
        ]

    return await _cached(f"spcat:artist-recent:{artist_id}", ARTIST_ALBUMS_TTL, make)


async def album(album_id: str) -> dict[str, Any] | None:
    """{"album": row, "tracks": [row, ...] in disc/track order} or None (cached 30 days). Each
    track's metadata is cached too, for resolve-on-play."""
    async def make() -> dict[str, Any] | None:
        a = await _get(f"albums/{album_id}")
        if not a.get("id"):
            return None
        page = a.get("tracks") or {}
        items = list(page.get("items") or [])
        offset = len(items)
        while page.get("next") and offset < 500:
            page = await _get(f"albums/{album_id}/tracks", {"limit": 50, "offset": offset})
            items += page.get("items") or []
            offset += 50
        tracks = sorted((_track_row(t, a) for t in items if t.get("id")), key=lambda t: (t["disc"], t["number"]))
        await run_db(external_cache.write_many,
                     {f"spcat:track:{t['id'][len(PREFIX):]}": {"v": t} for t in tracks})
        return {"album": _album_row(a, any(t["explicit"] for t in tracks)), "tracks": tracks}

    return await _cached(f"spcat:album:{album_id}", ALBUM_TTL, make)


async def cached_track(track_id: str) -> dict[str, Any] | None:
    """A catalog track this server listed on an album page, from the cache only (no ISRC)."""
    hit = await run_db(external_cache.read_cache, f"spcat:track:{track_id}", TRACK_TTL)
    return hit["v"] if hit else None


async def track(track_id: str) -> dict[str, Any] | None:
    """One track with its ISRC (single-track lookup; cached 30 days)."""
    async def make() -> dict[str, Any] | None:
        t = await _get(f"tracks/{track_id}")
        return _track_row(t, t.get("album") or {}) if t.get("id") else None

    return await _cached(f"spcat:track-full:{track_id}", TRACK_TTL, make)


def parse_id(value: str) -> str | None:
    """`spotify:<22 base62>` -> the id, else None (imported `spotify:h:<hash>` ids are not catalog ids)."""
    if not value.startswith(PREFIX):
        return None
    rest = value[len(PREFIX):]
    return rest if ID_RE.fullmatch(rest) else None


async def search(query: str) -> dict[str, list[dict[str, Any]]]:
    """One `search` call for tracks, albums and artists (10 each, the development-mode cap), in
    Spotify's order: {"tracks": [track row + "art" + "artistNames"], "albums": [album row],
    "artists": [{"id", "name", "art"}]}. Not cached here (the caller caches briefly)."""
    d = await _get("search", {"q": query, "type": "track,album,artist", "limit": PAGE})
    tracks = []
    for t in (d.get("tracks") or {}).get("items") or []:
        if not t or not t.get("id"):
            continue
        album_obj = t.get("album") or {}
        row = _track_row(t, album_obj)
        row["art"] = _art(album_obj.get("images"))
        row["artistNames"] = [a.get("name") or "" for a in t.get("artists") or []]
        tracks.append(row)
    albums = [_album_row(a) for a in (d.get("albums") or {}).get("items") or [] if a and a.get("id")]
    artists = [{"id": a["id"], "name": a.get("name") or "", "art": _art(a.get("images"))}
               for a in (d.get("artists") or {}).get("items") or [] if a and a.get("id")]
    return {"tracks": tracks, "albums": albums, "artists": artists}


async def artist_name(artist_id: str) -> str | None:
    """The artist's name (`GET /v1/artists/{id}`), or None when Spotify has no such artist."""
    d = await _get(f"artists/{artist_id}")
    return d.get("name") or None
