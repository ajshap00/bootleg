"""Last.fm top tags of tracks and artists (`track.getTopTags`, `artist.getTopTags`), for song genres.

Needs `LASTFM_API_KEY` (env or backend/.env, read by `config`); without it `enabled()` is False and
nothing here is called. The key travels as a query parameter, so request URLs and httpx exceptions
(which carry the URL) are never logged or put in an error message.

Polite use: one keep-alive client per event loop with the app's name as User-Agent, a token bucket
of RATE requests a second, a TIMEOUT per call, and no retries. Failures are errors, never misses:
a transport error, a 5xx, rate limiting (code 29) or a bad / suspended key (10, 26) raise
`LastfmError` and are not cached; rate limiting and a bad key also pause every call for a while.
Only "not found" (code 6) is a miss.

Results are cached in `ExternalCache`: tags as [[name, count], ...] (count 0-100, Last.fm's
relative weight), a track under `lastfm:track:<song key>` (`song_key`: normalized primary artist +
song title, featured artists dropped) and an artist under `lastfm:artist:<normalized name>`, for TTL
(60 days) or MISS_TTL (7 days) when no tag came back.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from sqlmodel import Session, col, select

from . import stats_agg as sa
from .config import settings
from .db import get_engine, run_db
from .external_cache import write_cache
from .models import ExternalCache
from .titles import primary_artist

log = logging.getLogger("bootleg.lastfm")

BASE = "https://ws.audioscrobbler.com/2.0/"
USER_AGENT = "Bootleg/1.0"
TIMEOUT = 10.0
RATE = 4.0  # requests a second
BURST = 4
TTL = timedelta(days=60)
MISS_TTL = timedelta(days=7)
RATE_LIMIT_PAUSE = 120.0  # seconds without calls after Last.fm says we are too fast
BAD_KEY_PAUSE = 3600.0  # ... after it rejects the key
NOT_FOUND = 6
BAD_KEY = {10, 26}  # invalid key, suspended key
RATE_LIMITED = 29

Tags = list[tuple[str, int]]


_KEY_RE = re.compile(r"(api_key=)[^&\s\"']+")


class _RedactKey(logging.Filter):
    """httpx logs each request URL at INFO; should anything turn that on, the key is masked."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            text = record.getMessage()
        except Exception:  # noqa: BLE001 - never break logging
            return True
        if "api_key=" in text:
            record.msg, record.args = _KEY_RE.sub(r"\1***", text), None
        return True


logging.getLogger("httpx").addFilter(_RedactKey())


class LastfmError(Exception):
    """Last.fm could not answer (down, rate limited, key rejected, paused). Never cached."""


_http: tuple[asyncio.AbstractEventLoop, httpx.AsyncClient] | None = None
_TRANSPORT: httpx.AsyncBaseTransport | None = None  # tests put a mock transport here
_bucket = {"tokens": float(BURST), "at": time.monotonic()}
_paused_until = 0.0


def enabled() -> bool:
    return bool(settings.lastfm_api_key)


def song_key(artist: str | None, title: str | None) -> str:
    """One song across ids and users: normalized primary artist | Stats song title."""
    return f"{sa.key_of(primary_artist(artist or ''))}|{sa.song_title(title or '')}"


def track_cache_key(artist: str | None, title: str | None) -> str:
    return f"lastfm:track:{song_key(artist, title)}"


def artist_cache_key(artist: str | None) -> str:
    return f"lastfm:artist:{sa.key_of(primary_artist(artist or ''))}"


def _client() -> httpx.AsyncClient:
    """One keep-alive client per event loop (tests run several loops)."""
    global _http
    loop = asyncio.get_running_loop()
    if _http is None or _http[0] is not loop:
        _http = (loop, httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT), headers={"User-Agent": USER_AGENT},
                                         transport=_TRANSPORT))
    return _http[1]


def _pause(seconds: float) -> None:
    global _paused_until
    _paused_until = max(_paused_until, time.monotonic() + seconds)


async def _take_token() -> None:
    while True:
        now = time.monotonic()
        if now < _paused_until:
            raise LastfmError("Last.fm calls paused")
        _bucket["tokens"] = min(BURST, _bucket["tokens"] + (now - _bucket["at"]) * RATE)
        _bucket["at"] = now
        if _bucket["tokens"] >= 1:
            _bucket["tokens"] -= 1
            return
        await asyncio.sleep((1 - _bucket["tokens"]) / RATE)


def parse_tags(data: dict[str, Any] | None) -> Tags:
    """[(tag name, count)] of a getTopTags answer, highest count first. `tag` may be a list, one
    object or missing; counts may be strings."""
    raw = ((data or {}).get("toptags") or {}).get("tag") or []
    if isinstance(raw, dict):
        raw = [raw]
    out: Tags = []
    for t in raw if isinstance(raw, list) else []:
        if not isinstance(t, dict):
            continue
        name = str(t.get("name") or "").strip()
        try:
            count = int(t.get("count") or 0)
        except (TypeError, ValueError):
            count = 0
        if name and count > 0:
            out.append((name, count))
    out.sort(key=lambda x: -x[1])
    return out


async def _get(method: str, params: dict[str, str]) -> dict[str, Any] | None:
    """The JSON answer, or None when Last.fm does not know the artist / track. Raises LastfmError."""
    if not enabled():
        raise LastfmError("Last.fm is not configured")
    await _take_token()
    query = {**params, "method": method, "api_key": settings.lastfm_api_key, "format": "json", "autocorrect": "1"}
    try:
        resp = await _client().get(BASE, params=query)
    except httpx.HTTPError as exc:  # its message can hold the URL (and the key): name the type only
        raise LastfmError(f"Last.fm {method}: {type(exc).__name__}") from None
    try:
        body = resp.json()
    except ValueError:
        body = None
    code = body.get("error") if isinstance(body, dict) else None
    if code is not None:
        try:
            code = int(code)
        except (TypeError, ValueError):
            code = -1
        if code == NOT_FOUND:
            return None
        if code == RATE_LIMITED:
            _pause(RATE_LIMIT_PAUSE)
        elif code in BAD_KEY:
            _pause(BAD_KEY_PAUSE)
            log.warning("Last.fm rejected the API key (error %s): calls paused", code)
        raise LastfmError(f"Last.fm {method} error {code}")
    if resp.status_code == 429:
        _pause(RATE_LIMIT_PAUSE)
    if resp.status_code != 200 or not isinstance(body, dict):
        raise LastfmError(f"Last.fm {method} answered {resp.status_code}")
    return body


def _clean_title(title: str) -> str:
    return sa._FEAT_RE.sub("", title or "").strip() or (title or "").strip()


async def fetch_track_tags(artist: str, title: str) -> Tags:
    """Network: a track's top tags ([] when Last.fm does not know it). The title without featured
    artists first; when that has no tags, the full title (Last.fm files some songs under it, e.g.
    "Bad and Boujee (feat. Lil Uzi Vert)"). Raises LastfmError."""
    clean = _clean_title(title)
    tags = parse_tags(await _get("track.gettoptags", {"artist": primary_artist(artist), "track": clean}))
    if not tags and clean != (title or "").strip():
        tags = parse_tags(await _get("track.gettoptags", {"artist": primary_artist(artist), "track": title.strip()}))
    return tags


async def fetch_artist_tags(artist: str) -> Tags:
    """Network: an artist's top tags ([] when Last.fm does not know them). Raises LastfmError."""
    data = await _get("artist.gettoptags", {"artist": primary_artist(artist)})
    return parse_tags(data)


# ---------------------------------------------------------------- cache

def _fresh(tags: Tags, fetched: datetime, now: datetime) -> bool:
    fetched = fetched if fetched.tzinfo else fetched.replace(tzinfo=timezone.utc)
    return now - fetched <= (TTL if tags else MISS_TTL)


def read_many(keys: list[str]) -> dict[str, Tags | None]:
    """Sync, cache-only: key -> tags ([] = looked up, none), None when not cached or stale."""
    out: dict[str, Tags | None] = {k: None for k in keys}
    todo = list(dict.fromkeys(keys))
    now = datetime.now(timezone.utc)
    with Session(get_engine()) as session:
        for i in range(0, len(todo), 500):
            for row in session.exec(select(ExternalCache).where(col(ExternalCache.key).in_(todo[i:i + 500]))).all():
                try:
                    tags = [(str(n), int(c)) for n, c in json.loads(row.value_json).get("v") or []]
                except (ValueError, TypeError, AttributeError):
                    continue
                if _fresh(tags, row.fetched_at, now):
                    out[row.key] = tags
    return out


async def _cached_or_fetch(key: str, fetch) -> Tags:  # noqa: ANN001
    hit = (await run_db(read_many, [key]))[key]
    if hit is not None:
        return hit
    tags = await fetch()
    await run_db(write_cache, key, {"v": [[n, c] for n, c in tags]})
    return tags


async def track_top_tags(artist: str, title: str) -> Tags:
    """A track's top tags, from the cache or Last.fm (then cached). Raises LastfmError."""
    return await _cached_or_fetch(track_cache_key(artist, title), lambda: fetch_track_tags(artist, title))


async def artist_top_tags(artist: str) -> Tags:
    """An artist's top tags, from the cache or Last.fm (then cached). Raises LastfmError."""
    return await _cached_or_fetch(artist_cache_key(artist), lambda: fetch_artist_tags(artist))
