"""The only module that imports ytmusicapi / yt_dlp.

Every public coroutine runs the blocking library call in a threadpool and returns
`schemas` objects (artwork already rewritten to the image proxy). Any failure from the
libraries becomes `ExtractionError`, which the app maps to HTTP 502.
"""
from __future__ import annotations

import asyncio
import importlib
import importlib.metadata
import logging
import math
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from functools import partial
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import anyio.to_thread
import httpx
from anyio import CapacityLimiter
from starlette.concurrency import run_in_threadpool
from ytmusicapi.exceptions import YTMusicServerError, YTMusicUserError

from . import attribution
from . import schemas as s
from .attribution import Evidence
from .unofficial_match import Candidate, strip_edition
from .errors import ApiError
from .titles import clean_channel, clean_title, detect_labels

EXTRACTION_HINT = "try: pip install -U yt-dlp (or POST /api/admin/update-ytdlp)"
# Progressive https only: an HLS/DASH manifest URL cannot be relayed as one audio file.
# AAC in MP4 before anything else (older iOS cannot play webm/opus): audio-only m4a, then
# audio-only mp4, then the muxed mp4 (AAC audio inside), and webm only when nothing else exists.
YDL_FORMAT = (
    "bestaudio[ext=m4a][protocol=https]/bestaudio[ext=mp4][protocol=https]/bestaudio[protocol=https]"
)
# visionOS player responses carry no pre-roll ad wait and need no JS player (no node run),
# so the URL plays at once. yt-dlp's default clients (tv first) return URLs that answer
# 403 until the ad would have finished (`available_at`, often 5-15 s away).
_FAST_RESOLVE_ARGS = {"youtube": {"player_client": ["visionos"], "skip": ["hls", "dash", "translated_subs"]}}
_FALLBACK_RESOLVE_ARGS = {"youtube": {"skip": ["hls", "dash", "translated_subs"]}}
log = logging.getLogger("bootleg.youtube")
SEARCH_CALL_SECONDS = 4.0  # each YT Music call of /api/search
YOUTUBE_SEARCH_SECONDS = 6.0  # the yt-dlp search of /api/search/youtube
# Stream resolve race (`resolve_stream`). The direct /player call normally answers in 60-260 ms,
# but YouTube sometimes holds a request for seconds; a second request then answers at once.
DIRECT_HEDGE_SECONDS = 0.35  # no direct answer yet: start a second direct call alongside
YTDLP_HEDGE_SECONDS = 0.9  # still none: also start yt-dlp's visionos client (~1 s)
# yt-dlp's visionos client gets this long from its start before yt-dlp's default clients take
# over, so they start by 2.9 s at the latest (the old single visionos time box was 3 s).
FAST_RESOLVE_SECONDS = 2.0
SUGGEST_SECONDS = 3.0  # /api/search/suggest
LIBRARY_TIMEOUT = 10  # seconds per HTTP request inside ytmusicapi / yt-dlp search, so abandoned calls end
# Library calls running at once, including ones a time box abandoned. Beyond it a call fails at
# once: when YouTube is this slow, queueing more threads only delays every answer. Keystroke
# searches have a pool of their own, so typing can never take the threads playback and pages need.
UPSTREAM_THREADS = 48
SEARCH_THREADS = 96  # about 9 keystrokes in flight (11 calls each) while YouTube throttles
_OFFICIAL_TYPES = {"MUSIC_VIDEO_TYPE_ATV", "MUSIC_VIDEO_TYPE_OMV", "MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC"}


class ExtractionError(Exception):
    """A YouTube lookup failed (usually yt-dlp / ytmusicapi out of date)."""

    def __init__(self, what: str, cause: BaseException | str | None = None) -> None:
        detail = f"{what}: {str(cause).strip().splitlines()[-1][:200]}" if cause else what
        self.message = f"{detail} ... {EXTRACTION_HINT}"
        super().__init__(self.message)


class SlotsFullError(ExtractionError):
    """Every upstream slot is taken: the call never started (`_call` fails fast)."""


def is_not_found(exc: BaseException) -> bool:
    """The id names nothing on YouTube (not a failed call): ytmusicapi rejects it (user error, or HTTP 400
    "Request contains an invalid argument."), the browse answer has no `contents` at all, or yt-dlp
    reports the video unavailable / the id truncated.
    A layout change fails deeper in the path and stays an upstream error (502)."""
    while exc is not None:
        if isinstance(exc, YTMusicUserError):
            return True
        text = str(exc.args[0]) if exc.args else ""
        # Only the id-specific 400: "Precondition check failed." means our client context is stale (502).
        if isinstance(exc, YTMusicServerError) and "HTTP 400" in text and "invalid argument" in text:
            return True
        if isinstance(exc, KeyError) and text.startswith("Unable to find 'contents' using path ['contents',"):
            return True
        if type(exc).__name__ == "DownloadError" and ("This video is unavailable" in text or "Incomplete YouTube ID" in text):
            return True
        exc = exc.__cause__
    return False


class AgeRestrictedError(ExtractionError):
    """The video needs a signed-in, age-verified account. Final: no other client is tried.

    `title`/`author`/`duration` come from the direct answer's videoDetails (empty from yt-dlp).
    """

    def __init__(self, cause: str, title: str = "", author: str = "", duration: float | None = None) -> None:
        super().__init__("Age-restricted video", cause)
        self.title, self.author, self.duration = title, author, duration


_AGE_STATUSES = {"AGE_CHECK_REQUIRED", "AGE_VERIFICATION_REQUIRED"}
_AGE_REASON = re.compile(r"confirm your age|age[- ]restricted|inappropriate for some users", re.IGNORECASE)


def _is_age_gate(playability: dict[str, Any]) -> bool:
    """An age gate, not the LOGIN_REQUIRED bot check (which a fresh visitor ID or yt-dlp may pass)."""
    status = playability.get("status")
    if status in _AGE_STATUSES:
        return True
    return status == "LOGIN_REQUIRED" and bool(
        playability.get("desktopLegacyAgeGateReason") or _AGE_REASON.search(str(playability.get("reason") or ""))
    )


# ---------------------------------------------------------------- library access

_ytm = None
_ytm_built = 0.0  # monotonic time the current client was built
_ytm_lock = threading.Lock()
# A long-lived client can go bad: after a while YT Music answers its session (visitor id, cookies)
# with "No results" for every search and artist pages it cannot parse, while a fresh session from
# the same IP works. A client at least this old is rebuilt when it shows that, at most once per period.
CLIENT_RENEW_SECONDS = 120.0


def _ytmusic():
    global _ytm, _ytm_built
    with _ytm_lock:
        if _ytm is None:
            import requests
            from ytmusicapi import YTMusic

            session = requests.Session()
            session.request = partial(session.request, timeout=LIBRARY_TIMEOUT)  # type: ignore[method-assign]
            _ytm = YTMusic(requests_session=session)
            _ytm_built = time.monotonic()
        return _ytm


def _renew_ytmusic(why: str) -> bool:
    """Drop the shared client so the next call starts a fresh session; False (nothing done) when
    the current one is younger than CLIENT_RENEW_SECONDS. Calls in flight finish on the old one."""
    global _ytm
    with _ytm_lock:
        if _ytm is None or time.monotonic() - _ytm_built < CLIENT_RENEW_SECONDS:
            return False
        _ytm = None
    log.warning("YT Music client renewed (%s)", why)
    return True


def _ydl(extra: dict[str, Any] | None = None):
    import yt_dlp

    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        "js_runtimes": {"node": {}},
        "socket_timeout": 20,
    }
    opts.update(extra or {})
    return yt_dlp.YoutubeDL(opts)


def ytdlp_version(package: str = "yt-dlp") -> str:
    try:
        return importlib.metadata.version(package)
    except importlib.metadata.PackageNotFoundError:
        return "unknown"


def update_ytdlp_blocking() -> dict[str, Any]:
    """`pip install -U yt-dlp yt-dlp-ejs` in this interpreter, then drop the old modules.

    `changed` is True when either package's version moved; only then are the modules dropped,
    so a no-op check (the daily one, usually) leaves the running code alone."""
    before, before_ejs = ytdlp_version(), ytdlp_version("yt-dlp-ejs")
    proc = subprocess.run(
        [sys.executable, "-m", "pip", "install", "-U", "yt-dlp", "yt-dlp-ejs"],
        capture_output=True, text=True, timeout=300, check=False,
    )
    importlib.invalidate_caches()
    after, after_ejs = ytdlp_version(), ytdlp_version("yt-dlp-ejs")
    changed = (before, before_ejs) != (after, after_ejs)
    if changed:
        for name in [m for m in sys.modules if m == "yt_dlp" or m.startswith("yt_dlp.") or m.startswith("yt_dlp_ejs")]:
            del sys.modules[name]
        global _visionos
        _visionos = None  # re-read the client table from the new yt-dlp
    return {
        "ok": proc.returncode == 0,
        "before": before,
        "after": after,
        "changed": changed,
        "output": (proc.stdout + proc.stderr)[-4000:],
    }


async def update_ytdlp() -> dict[str, Any]:
    return await run_in_threadpool(update_ytdlp_blocking)


# ---------------------------------------------------------------- artwork + mapping

_GOOGLE_SIZE_RE = re.compile(r"=w(\d+)-h(\d+)")


def _is_google(url: str) -> bool:
    host = urlparse(url).hostname or ""
    return host.endswith("googleusercontent.com") or host.endswith("ggpht.com")


def best_artwork(thumbs: list[dict[str, Any]] | None, square: bool = True, size: int = 544) -> str | None:
    """Pick the largest thumbnail; upscale square Google-hosted art to `size` px."""
    thumbs = [t for t in (thumbs or []) if t and t.get("url")]
    if not thumbs:
        return None
    top = max(thumbs, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
    url: str = top["url"]
    if square and _is_google(url):
        m = _GOOGLE_SIZE_RE.search(url)
        if m and int(m.group(1)) < size:
            url = _GOOGLE_SIZE_RE.sub(f"=w{size}-h{size}", url, count=1)
    return s.proxy_url(url)


def _square_from_banner(thumbs: list[dict[str, Any]] | None, size: int = 544) -> str | None:
    """Artist headers are wide; Google image URLs can be re-cropped to a square."""
    thumbs = [t for t in (thumbs or []) if t and t.get("url")]
    if not thumbs:
        return None
    url: str = max(thumbs, key=lambda t: t.get("width") or 0)["url"]
    if _is_google(url) and _GOOGLE_SIZE_RE.search(url):
        url = _GOOGLE_SIZE_RE.sub(f"=w{size}-h{size}", url, count=1)
    return s.proxy_url(url)


def parse_duration(value: Any) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str) and re.fullmatch(r"\d+(?::\d{1,2}){1,2}", value.strip()):
        secs = 0
        for part in value.strip().split(":"):
            secs = secs * 60 + int(part)
        return float(secs)
    return 0.0


_VIEWS_RE = re.compile(r"([\d.,]+)\s*([KMB])?", re.IGNORECASE)
_VIEW_SCALE = {"k": 1_000, "m": 1_000_000, "b": 1_000_000_000}


def parse_views(value: Any) -> int | None:
    """YouTube view counts: 1234, "1.2M", "12K", "1,234 views"; None when unknown."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value)
    m = _VIEWS_RE.search(value) if isinstance(value, str) else None
    if not m:
        return None
    try:
        number = float(m.group(1).replace(",", ""))
    except ValueError:
        return None
    return round(number * _VIEW_SCALE.get((m.group(2) or "").lower(), 1))


def _artists(item: dict[str, Any]) -> list[dict[str, Any]]:
    arts = item.get("artists") or item.get("artist") or []
    if isinstance(arts, dict):
        arts = [arts]
    if isinstance(arts, str):
        arts = [{"name": arts, "id": None}]
    return [a for a in arts if isinstance(a, dict) and a.get("name")]


def track_from_ytm(
    item: dict[str, Any],
    *,
    fallback_thumbs: list[dict[str, Any]] | None = None,
    album_name: str | None = None,
    album_id: str | None = None,
    is_song: bool | None = None,
) -> s.Track | None:
    """Map any ytmusicapi song/video/watch/playlist item to a Track (None if unplayable)."""
    video_id = item.get("videoId")
    if not video_id:
        return None
    raw_title = item.get("title") or ""
    arts = _artists(item)
    channel = arts[0]["name"] if arts else ""
    vtype = item.get("videoType")
    if is_song is None:
        is_song = vtype == "MUSIC_VIDEO_TYPE_ATV" or item.get("resultType") == "song"
    official = vtype in _OFFICIAL_TYPES if vtype else bool(is_song)
    duration = parse_duration(item.get("duration_seconds") or item.get("length") or item.get("duration"))
    artist_id = arts[0].get("id") if arts else None
    if official and is_song:
        title = raw_title
        artist = ", ".join(a["name"] for a in arts) or channel
    else:
        title, artist = clean_title(raw_title, channel)
        if not artist:
            artist = channel
        # A fan upload's artist comes from its title; the uploader's id would point elsewhere.
        if not official and attribution.norm(artist) != attribution.norm(clean_channel(channel)):
            artist_id = None
    album = item.get("album")
    if isinstance(album, dict):
        album_name, album_id = album.get("name") or album_name, album.get("id") or album_id
    elif isinstance(album, str):
        album_name = album
    thumbs = item.get("thumbnails") or item.get("thumbnail") or fallback_thumbs
    if isinstance(thumbs, dict):
        thumbs = thumbs.get("thumbnails")
    return s.Track(
        id=video_id,
        video_id=video_id,
        source="ytmusic" if official else "youtube",
        title=title,
        original_title=raw_title,
        artist=artist,
        artist_id=artist_id,
        album=album_name,
        album_id=album_id,
        duration=duration,
        artwork_url=best_artwork(thumbs, square=bool(is_song)),
        labels=detect_labels(raw_title, channel, "", duration, bool(is_song)),
        views=parse_views(item.get("views")),
        explicit=bool(item.get("isExplicit")),
    )


def ytm_evidence(item: dict[str, Any]) -> Evidence:
    arts = _artists(item)
    return Evidence(channel=arts[0]["name"] if arts else "", artist_channel=bool(arts and arts[0].get("id")))


def flat_evidence(entry: dict[str, Any]) -> Evidence:
    return Evidence(channel=entry.get("channel") or entry.get("uploader") or "", description=entry.get("description") or "")


def track_from_flat(entry: dict[str, Any]) -> s.Track | None:
    """Map a yt-dlp flat search entry (plain YouTube) to a Track."""
    video_id = entry.get("id")
    if not video_id or entry.get("live_status") in {"is_live", "is_upcoming"}:
        return None
    raw_title = entry.get("title") or ""
    channel = entry.get("channel") or entry.get("uploader") or ""
    duration = float(entry.get("duration") or 0)
    if duration <= 0:
        return None
    title, artist = clean_title(raw_title, channel)
    thumbs = entry.get("thumbnails") or []
    if not thumbs:
        thumbs = [{"url": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg", "width": 480, "height": 360}]
    return s.Track(
        id=video_id,
        video_id=video_id,
        source="youtube",
        title=title,
        original_title=raw_title,
        artist=artist or channel,
        duration=duration,
        artwork_url=best_artwork(thumbs, square=False),
        labels=detect_labels(raw_title, channel, entry.get("description"), duration, False),
        views=parse_views(entry.get("view_count")),
    )


_KIND = {"album": "album", "single": "single", "ep": "ep"}


def _album_summary(item: dict[str, Any], default_artist: str = "", kind: str | None = None) -> s.AlbumSummary | None:
    browse_id = item.get("browseId")
    if not browse_id:
        return None
    arts = _artists(item)
    k = kind or _KIND.get(str(item.get("type") or "album").lower(), "album")
    return s.AlbumSummary(
        browse_id=browse_id,
        title=item.get("title") or "",
        artist=", ".join(a["name"] for a in arts) or default_artist,
        year=item.get("year"),
        artwork_url=best_artwork(item.get("thumbnails")),
        kind=k,  # type: ignore[arg-type]
        explicit=bool(item.get("isExplicit")),
    )


def _artist_summary(item: dict[str, Any]) -> s.ArtistSummary | None:
    browse_id = item.get("browseId")
    name = item.get("artist") or item.get("title") or item.get("name")
    # The "Top result" artist card carries its id and name only inside `artists`.
    if not browse_id or not name:
        arts = _artists(item)
        if arts:
            browse_id = browse_id or arts[0].get("id")
            name = name or arts[0]["name"]
    if not browse_id or not name:
        return None
    return s.ArtistSummary(
        browse_id=browse_id,
        name=name,
        artwork_url=_square_from_banner(item.get("thumbnails")),
        subscribers=item.get("subscribers"),
    )


def _playlist_summary(item: dict[str, Any]) -> s.YtPlaylistSummary | None:
    pid = item.get("playlistId") or item.get("browseId")
    if not pid:
        return None
    if pid.startswith("VL"):
        pid = pid[2:]
    author = item.get("author")
    if isinstance(author, list):
        author = author[0].get("name") if author else None
    elif isinstance(author, dict):
        author = author.get("name")
    count = item.get("itemCount")
    return s.YtPlaylistSummary(
        playlist_id=pid,
        title=item.get("title") or "",
        author=author,
        artwork_url=best_artwork(item.get("thumbnails"), square=False),
        count=str(count) if count else None,
    )


_slots = threading.BoundedSemaphore(UPSTREAM_THREADS)
_search_slots = threading.BoundedSemaphore(SEARCH_THREADS)
_limiter: tuple[asyncio.AbstractEventLoop, CapacityLimiter] | None = None


class _Slot:
    """One of UPSTREAM_THREADS, released exactly once: by the thread when it finishes, or by the
    caller when it gave up before the thread started (anyio then never runs the function)."""

    def __init__(self, pool: threading.BoundedSemaphore) -> None:
        self._pool = pool
        self._lock = threading.Lock()
        self._state = "queued"  # -> "running" (thread releases) | "released"

    def run(self, fn):  # noqa: ANN001, ANN202 - in the worker thread
        with self._lock:
            if self._state == "released":
                return None
            self._state = "running"
        try:
            return fn()
        finally:
            self._pool.release()

    def abandon(self) -> None:
        with self._lock:
            if self._state == "queued":
                self._state = "released"
                self._pool.release()


def _upstream_limiter() -> CapacityLimiter:
    """Threads of their own (one limiter per event loop: tests run several), so slow YouTube
    calls never hold the default pool that sync dependencies (auth) and endpoints need."""
    global _limiter
    loop = asyncio.get_running_loop()
    if _limiter is None or _limiter[0] is not loop:
        _limiter = (loop, CapacityLimiter(UPSTREAM_THREADS + SEARCH_THREADS))
    return _limiter[1]


async def _call(what: str, fn, *args, _pool: threading.BoundedSemaphore = _slots, **kwargs):
    """Run a blocking library call in a worker thread; map failures to ExtractionError.

    Cancellable: a time box (`asyncio.wait_for`) or a dropped request returns at once and the
    thread finishes on its own (LIBRARY_TIMEOUT bounds it), still holding its slot.
    """
    if not _pool.acquire(blocking=False):
        log.warning("%s: too many YouTube calls in flight", what)
        raise SlotsFullError(what, "too many YouTube calls in flight")
    slot = _Slot(_pool)
    try:
        return await anyio.to_thread.run_sync(
            slot.run, partial(fn, *args, **kwargs), abandon_on_cancel=True, limiter=_upstream_limiter()
        )
    except BaseException as exc:
        slot.abandon()
        if isinstance(exc, (ExtractionError, ApiError)) or not isinstance(exc, Exception):
            raise
        raise ExtractionError(what, exc) from exc


# ---------------------------------------------------------------- search

def _ytdlp_search_blocking(query: str, count: int = 20) -> list[dict[str, Any]]:
    with _ydl({"extract_flat": True, "socket_timeout": LIBRARY_TIMEOUT}) as ydl:
        info = ydl.extract_info(f"ytsearch{count}:{query}", download=False)
    return [e for e in (info or {}).get("entries", []) if e]


async def search_youtube(query: str, count: int = 20) -> list[s.Track]:
    entries = await _call("YouTube search failed", _ytdlp_search_blocking, query, count)
    return [t for t in (track_from_flat(e) for e in entries) if t]


def _ytm_search_blocking(query: str, filt: str | None) -> list[dict[str, Any]]:
    return _ytmusic().search(query, filter=filt, limit=20)


def _top_result(items: list[dict[str, Any]], songs: list[s.Track]) -> s.TopResult | None:
    top = next((i for i in items if i.get("category") == "Top result"), items[0] if items else None)
    if not top:
        return None
    rtype = top.get("resultType")
    if rtype in {"song", "video"}:
        known = next((t for t in songs if t.id == top.get("videoId")), None)
        track = known or track_from_ytm(top, is_song=rtype == "song")
        return s.TopResult(type="track", track=track) if track else None
    if rtype == "album":
        album = _album_summary(top)
        return s.TopResult(type="album", album=album) if album else None
    if rtype == "artist":
        artist = _artist_summary(top)
        return s.TopResult(type="artist", artist=artist) if artist else None
    if rtype == "playlist":
        pl = _playlist_summary(top)
        return s.TopResult(type="playlist", playlist=pl) if pl else None
    return None


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower().replace("&", "and").replace("$", "s"))


def _merge(primary: list[Any], extra: list[Any], key) -> list[Any]:
    seen = {key(x) for x in primary}
    return primary + [x for x in extra if key(x) not in seen and not seen.add(key(x))]


def _top_title(top: s.TopResult) -> str:
    if top.type == "track" and top.track:
        return top.track.title
    if top.type == "album" and top.album:
        return top.album.title
    if top.type == "playlist" and top.playlist:
        return top.playlist.title
    return ""


def _promote_loose_song(top: s.TopResult | None, query: str, youtube: list[s.Track]) -> s.TopResult | None:
    """A song not on streaming surfaces only as a YouTube video: make it the top result."""
    q = _norm(query)
    if not youtube or not _norm(youtube[0].title) or _norm(youtube[0].title) not in q:
        return top
    if top is None or (top.type == "track" and top.track and _norm(top.track.title) not in q):
        return s.TopResult(type="track", track=youtube[0])
    return top


def smart_top(
    top: s.TopResult | None, query: str, artists: list[s.ArtistSummary], youtube: list[s.Track],
) -> s.TopResult | None:
    """The top result from YT Music's pick: an artist-name query opens with that artist, a loose
    song (only on YouTube) whose title is the query takes over. Also applied to Spotify-first results."""
    # Searching an artist's name should open with that artist, whatever YT Music ranked first.
    # Only when YT Music's own pick is not itself an exact title match ("halo" the song stays).
    match = artists[0] if artists and _norm(artists[0].name) == _norm(query) else None
    if match and not (top and (top.type == "artist" or _norm(_top_title(top)) == _norm(query))):
        top = s.TopResult(type="artist", artist=match)
    if top is None and artists and _norm(query) in _norm(artists[0].name):
        top = s.TopResult(type="artist", artist=artists[0])
    return _promote_loose_song(top, query, youtube)


async def _boxed(seconds: float, what: str, fn, *args):
    """`_call` with a deadline: a slow upstream call fails like an erroring one."""
    try:
        return await asyncio.wait_for(_call(what, fn, *args, _pool=_search_slots), seconds)
    except TimeoutError as exc:
        raise ExtractionError(what, "timed out") from exc


async def search(query: str) -> s.SearchResults:
    return (await search_with_status(query))[0]


_SEARCH_PARTS = ("top", "songs", "albums", "artists", "videos")
NO_RESULTS = "No results for"


async def _search_calls(query: str) -> list[Any]:
    """The five YT Music searches of `/api/search` (`_SEARCH_PARTS` order); a failed or timed-out
    one is its exception."""
    box = SEARCH_CALL_SECONDS
    return await asyncio.gather(
        *(_boxed(box, f"YT Music {part} search failed", _ytm_search_blocking, query, None if part == "top" else part)
          for part in _SEARCH_PARTS),
        return_exceptions=True,
    )


def _looks_cut_off(raw: list[Any]) -> bool:
    """Nothing came back but "no results" answers: a gibberish query, or a client YT Music stopped
    answering (`_renew_ytmusic`). Timeouts and other errors are not this."""
    return all(
        (isinstance(r, list) and not r) or (isinstance(r, ExtractionError) and NO_RESULTS in str(r.__cause__ or r))
        for r in raw
    )


async def search_with_status(query: str) -> tuple[s.SearchResults, bool]:
    """YT Music search results and whether any call failed or timed out (degraded)."""
    raw = await _search_calls(query)
    if _looks_cut_off(raw) and _renew_ytmusic(f"search {query!r} came back empty"):
        raw = await _search_calls(query)
    mixed, songs_raw, albums_raw, artists_raw, videos_raw = raw
    degraded = any(isinstance(r, Exception) for r in raw)
    if degraded:
        failed = [name for name, r in zip(_SEARCH_PARTS, raw) if isinstance(r, Exception)]
        log.warning("search %r: %s failed (%s)", query, ", ".join(failed),
                    next(str(r) for r in raw if isinstance(r, Exception))[:160])
    if all(isinstance(r, Exception) for r in (mixed, songs_raw, videos_raw)):
        raise mixed  # type: ignore[misc]
    mixed_items: list[dict[str, Any]] = [] if isinstance(mixed, Exception) else mixed
    songs = [
        t for t in (track_from_ytm(i, is_song=True) for i in ([] if isinstance(songs_raw, Exception) else songs_raw))
        if t
    ]
    song_ids = {t.id for t in songs}
    video_items = [] if isinstance(videos_raw, Exception) else videos_raw
    videos = [t for t in (track_from_ytm(i, is_song=False) for i in video_items) if t]
    youtube = [t for t in videos if t.id not in song_ids]
    evidence = {i["videoId"]: ytm_evidence(i) for i in video_items if i.get("videoId")}
    youtube = await attribution.attribute(youtube, evidence)
    albums, artists, playlists = [], [], []
    for item in mixed_items:
        rtype = item.get("resultType")
        if rtype == "album" and (a := _album_summary(item)):
            albums.append(a)
        elif rtype == "artist" and (ar := _artist_summary(item)):
            artists.append(ar)
        elif rtype == "playlist" and (p := _playlist_summary(item)):
            playlists.append(p)
    # The mixed search returns only ~3 albums and few artists; the filtered searches fill them out.
    if not isinstance(artists_raw, Exception):
        filtered = [a for a in (_artist_summary(i) for i in artists_raw) if a]
        artists = _merge(filtered[:1], _merge(artists, filtered[1:], lambda a: a.browse_id), lambda a: a.browse_id)
    if not isinstance(albums_raw, Exception):
        albums = _merge(albums, [a for a in (_album_summary(i) for i in albums_raw) if a], lambda a: a.browse_id)
    top = smart_top(_top_result(mixed_items, songs), query, artists, youtube)
    results = s.SearchResults(
        query=query,
        top=top,
        songs=songs,
        albums=albums,
        artists=artists,
        playlists=playlists,
        youtube=youtube,
    )
    results.degraded = degraded
    return results, degraded


async def search_youtube_only(query: str) -> tuple[list[s.Track], bool]:
    """Plain-YouTube (yt-dlp) results, attributed cache-only, and whether the search failed.

    A failure or timeout yields `[]`: this section is optional and yt-dlp search is often blocked.
    """
    try:
        entries = await _boxed(YOUTUBE_SEARCH_SECONDS, "YouTube search failed", _ytdlp_search_blocking, query, 20)
    except ExtractionError as exc:
        log.info("plain YouTube search failed for %r: %s", query, exc.message)
        return [], True
    tracks = [t for t in (track_from_flat(e) for e in entries) if t]
    evidence = {e["id"]: flat_evidence(e) for e in entries if e.get("id")}
    return await attribution.attribute(tracks, evidence), False


async def search_artists(query: str) -> list[s.ArtistSummary]:
    """YT Music `artists` filter results (used to confirm fan-upload attribution)."""
    raw = await _call("YT Music artist search failed", _ytm_search_blocking, query, "artists")
    return [a for a in map(_artist_summary, raw) if a]


async def search_songs_raw(query: str) -> list[dict[str, Any]]:
    """YT Music `songs` filter results as ytmusicapi returns them (title, artists with ids)."""
    return await _call("YT Music song search failed", _ytm_search_blocking, query, "songs")


async def suggest(query: str) -> list[str]:
    return await _boxed(SUGGEST_SECONDS, "Suggestions failed", lambda: _ytmusic().get_search_suggestions(query))


# ---------------------------------------------------------------- artist / album / playlist

class _Capture:
    """The shared client with its raw answers recorded: ytmusicapi drops the "345M plays" column of
    an artist's songs, so the counts are read from the same responses (no extra call). Per call, so
    concurrent threads never see each other's answers."""

    def __init__(self, ytm: Any) -> None:
        self._ytm = ytm
        self.responses: list[Any] = []

    def __getattr__(self, name: str) -> Any:
        return getattr(self._ytm, name)

    def _send_request(self, *args: Any, **kwargs: Any) -> Any:
        response = self._ytm._send_request(*args, **kwargs)
        self.responses.append(response)
        return response


_PLAYS = re.compile(r"^([\d.,]+\s*[KMB]?)\s+plays?$", re.IGNORECASE)


def _plays_by_video(responses: list[Any]) -> dict[str, str]:
    """videoId -> play count text ("345M") from every song row in raw YT Music responses."""
    out: dict[str, str] = {}

    def walk(node: Any) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item)
        elif isinstance(node, dict):
            row = node.get("musicResponsiveListItemRenderer")
            if isinstance(row, dict):
                video_id = (row.get("playlistItemData") or {}).get("videoId")
                for col in row.get("flexColumns") or []:
                    runs = (((col.get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs")) or []
                    for run in runs:
                        m = _PLAYS.match(str(run.get("text") or "").strip())
                        if video_id and m:
                            out[video_id] = m.group(1)
                return
            for value in node.values():
                walk(value)

    walk(responses)
    return out


def _with_plays(items: list[dict[str, Any]], plays: dict[str, str]) -> list[dict[str, Any]]:
    for item in items:
        if not item.get("views") and (count := plays.get(item.get("videoId") or "")):
            item["views"] = count
    return items


def _artist_songs_blocking(browse_id: str | None) -> list[dict[str, Any]]:
    if not browse_id:
        return []
    playlist_id = browse_id[2:] if browse_id.startswith("VL") else browse_id
    ytm = _ytmusic()
    cap = _Capture(ytm)
    tracks = type(ytm).get_playlist(cap, playlist_id, limit=10).get("tracks", [])
    return _with_plays(tracks, _plays_by_video(cap.responses))


def _get_artist(ytm: Any, browse_id: str, cap: _Capture | None = None) -> dict[str, Any]:
    """`get_artist` with the songs shelf's play counts kept (as `views`). `cap`: records the raw
    answers for the caller (kept when the page does not parse)."""
    cap = cap or _Capture(ytm)
    raw = type(ytm).get_artist(cap, browse_id)
    _with_plays((raw.get("songs") or {}).get("results") or [], _plays_by_video(cap.responses))
    return raw


def _artist_or_channel_blocking(browse_id: str) -> tuple[dict[str, Any], bool]:
    """Fetch an artist page; fall back to a user/channel page.

    YT Music search lists plain YouTube channels (uploaders, fan accounts, and
    artists' non-music channels) as artists. Their browse page has no
    `musicImmersiveHeaderRenderer`, so `get_artist` raises a KeyError; `get_user`
    parses that layout. Returns `(raw, is_channel)`.
    """
    ytm = _ytmusic()
    cap = _Capture(ytm)
    try:
        raw = _get_artist(ytm, browse_id, cap)
        _empty_artists.pop(browse_id, None)
        return raw, False
    except (KeyError, IndexError, TypeError) as artist_exc:
        try:
            user = ytm.get_user(browse_id)
        except Exception:
            user = None
        if user and user.get("name"):
            _empty_artists.pop(browse_id, None)
            return user, True
        # Neither layout parsed: a real artist page on a client gone bad looks exactly like this.
        if _renew_ytmusic(f"artist page {browse_id} did not parse"):
            ytm = _ytmusic()
            cap = _Capture(ytm)
            try:
                raw = _get_artist(ytm, browse_id, cap)
                _empty_artists.pop(browse_id, None)
                return raw, False
            except (KeyError, IndexError, TypeError):
                pass
        if cap.responses and _is_empty_artist_page(cap.responses[0]):
            _empty_artists[browse_id] = time.monotonic() + EMPTY_ARTIST_TTL
        raise ApiError(404, "not an artist page", "not_an_artist") from artist_exc


# YT Music search lists some channels as artists whose page is an empty shell: an artist header and
# one "Music" tab with no content, and no YouTube uploads either. Search hides the ids found so.
EMPTY_ARTIST_TTL = 7 * 24 * 3600.0  # outlives search's daily recheck, which refreshes it
_empty_artists: dict[str, float] = {}  # browse id -> hidden from search until (monotonic)


def _is_empty_artist_page(response: Any) -> bool:
    """A well-formed artist page with nothing on it (not a page that failed to parse)."""
    if not isinstance(response, dict):
        return False
    header = (response.get("header") or {}).get("musicImmersiveHeaderRenderer") or {}
    if not ((header.get("title") or {}).get("runs") or [{}])[0].get("text"):
        return False
    tabs = ((response.get("contents") or {}).get("singleColumnBrowseResultsRenderer") or {}).get("tabs")
    return bool(tabs) and all(not (tab.get("tabRenderer") or {}).get("content") for tab in tabs)


def is_empty_artist(browse_id: str) -> bool:
    """`browse_id` was last seen as an empty artist page (`_is_empty_artist_page`)."""
    until = _empty_artists.get(browse_id)
    if until is None:
        return False
    if until < time.monotonic():
        _empty_artists.pop(browse_id, None)
        return False
    return True


async def _channel_uploads(raw: dict[str, Any]) -> list[s.Track]:
    """A plain channel's uploads (or a name search when it shows none), attributed."""
    videos = (raw.get("videos") or {}).get("results") or []
    uploads = [t for t in (track_from_ytm(i, is_song=False) for i in videos) if t][:25]
    evidence = {i["videoId"]: ytm_evidence(i) for i in videos if i.get("videoId")}
    if not uploads:
        try:
            entries = await _call("YouTube search failed", _ytdlp_search_blocking, raw["name"], 15)
        except ExtractionError:
            entries = []
        uploads = [t for t in (track_from_flat(e) for e in entries) if t]
        evidence = {e["id"]: flat_evidence(e) for e in entries if e.get("id")}
    return await attribution.attribute(uploads, evidence)


def _release_key(item: dict[str, Any]) -> tuple[str, str]:
    return _norm(item.get("title") or ""), str(item.get("year") or "")


def _merge_releases(shown: list[dict[str, Any]], full: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The full list plus any page release it lacks.

    YT Music's full grid can omit releases the artist page shows (J. Cole's grid has no
    "4 Your Eyez Only"), so the page's ~10 are added back. A page release whose title and year
    are already in the full list under another id (explicit/clean twin) is not added twice.
    Page items carry `isExplicit` and `artists`, which full-grid items lack.
    """
    page = {i.get("browseId"): i for i in shown}
    merged = [{**i, **page.get(i.get("browseId"), {})} for i in full]
    ids = {i.get("browseId") for i in full}
    keys = {_release_key(i) for i in full}
    return merged + [i for i in shown if i.get("browseId") not in ids and _release_key(i) not in keys]


def _collapse_editions(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One entry per edition pair: two editions of the same title and year ("Take Care (Deluxe)" and
    "Take Care (Deluxe Version)") show once, the explicit one when YT says which. A plain title
    and its deluxe stay separate releases."""
    def key(item: dict[str, Any]) -> tuple[str, str] | None:
        title = item.get("title") or ""
        base = strip_edition(title)
        return (_norm(base), str(item.get("year") or "")) if base != title.strip() else None

    keep: dict[tuple[str, str], int] = {}
    out: list[dict[str, Any]] = []
    for item in items:
        k = key(item)
        if k is None or k not in keep:
            if k is not None:
                keep[k] = len(out)
            out.append(item)
        elif item.get("isExplicit") and not out[keep[k]].get("isExplicit"):
            out[keep[k]] = item
    return out


def _newest_first(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Stable sort by year, newest first; undated releases last."""
    def key(item: dict[str, Any]) -> int:
        year = str(item.get("year") or "")
        return -int(year) if year.isdigit() else 1
    return sorted(items, key=key)


# The artist page's Songs playlist and full album/singles lists each get this long; a throttled
# call can take 6-9 s, and the page then serves its own shelves (marked degraded, retried soon).
ARTIST_PART_SECONDS = 3.0


async def _artist_releases(block: dict[str, Any] | None, seconds: float | None = None) -> tuple[list[dict[str, Any]], bool]:
    """All of an artist's albums (or singles), newest first, and whether the full list failed.

    The artist page shows only ~10 releases; the full list comes from `get_artist_albums`, within
    `seconds` when given (the artist page; the released-songs build waits for the whole list).
    """
    block = block or {}
    shown = block.get("results") or []
    if not block.get("browseId") or not block.get("params"):
        return _newest_first(_collapse_editions(shown)), False
    try:
        full = await asyncio.wait_for(_call(
            "Artist albums failed",
            lambda: _ytmusic().get_artist_albums(block["browseId"], block["params"], limit=None),
        ), seconds)
    except (ExtractionError, TimeoutError):
        return _newest_first(shown), True
    return _newest_first(_collapse_editions(_merge_releases(shown, full))), False


async def artist_with_status(
    browse_id: str, raw_page: tuple[dict[str, Any], bool] | None = None
) -> tuple[s.ArtistPage, bool, bool]:
    """The artist page, whether a full album/singles list failed (the page then shows only
    the first ~10, so callers cache it briefly), and whether the Songs playlist call failed (top
    songs then come from the page shelf, which has no durations). `raw_page`: an already fetched
    `_artist_or_channel_blocking` answer, so the lookup is not made twice."""
    raw, is_channel = raw_page or await _call("Artist lookup failed", _artist_or_channel_blocking, browse_id)
    if is_channel:
        # A plain channel has uploads, not songs/albums; search by name only when it shows none.
        page = s.ArtistPage(browse_id=browse_id, name=raw["name"], from_youtube=await _channel_uploads(raw))
        return page, False, False
    name = raw.get("name") or ""
    songs_block = raw.get("songs") or {}

    async def top_songs_task() -> tuple[list[s.Track], bool]:
        try:
            full = await asyncio.wait_for(
                _call("Artist songs failed", _artist_songs_blocking, songs_block.get("browseId")), ARTIST_PART_SECONDS)
            song_items = [i for i in full if i.get("videoId")]
        except (ExtractionError, TimeoutError):
            song_items = []
        failed = bool(songs_block.get("browseId")) and not song_items
        if not song_items:
            song_items = songs_block.get("results") or []
        return [t for t in (track_from_ytm(i, is_song=True) for i in song_items) if t][:25], failed

    (top_songs, songs_failed), ((albums_items, albums_failed), (singles_items, singles_failed)) = await asyncio.gather(
        top_songs_task(),
        asyncio.gather(_artist_releases(raw.get("albums"), ARTIST_PART_SECONDS),
                       _artist_releases(raw.get("singles"), ARTIST_PART_SECONDS)),
    )
    albums = [a for a in (_album_summary(i, name, "album") for i in albums_items) if a]
    singles = [a for a in (_album_summary(i, name, "single") for i in singles_items) if a]
    thumbs = raw.get("thumbnails")
    header = None
    if thumbs:
        header = s.proxy_url(max(thumbs, key=lambda t: t.get("width") or 0)["url"])
    page = s.ArtistPage(
        browse_id=browse_id,
        name=name,
        description=raw.get("description"),
        header_url=header,
        artwork_url=_square_from_banner(thumbs),
        subscribers=raw.get("subscribers"),
        top_songs=top_songs,
        albums=albums,
        singles=singles,
        related=related_artists(raw),
    )
    return page, albums_failed or singles_failed, songs_failed


def related_artists(raw: dict[str, Any], limit: int = 20) -> list[s.ArtistSummary]:
    """The artist page's "Fans might also like" shelf (`get_artist`'s `related` block)."""
    items = ((raw.get("related") or {}).get("results")) or []
    out: list[s.ArtistSummary] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        summary = _artist_summary(item)
        if summary and summary.browse_id not in seen and summary.browse_id != raw.get("channelId"):
            seen.add(summary.browse_id)
            out.append(summary)
    return out[:limit]


async def artist_from_youtube(browse_id: str, name: str, top_ids: set[str]) -> tuple[list[s.Track], bool]:
    """(plain-YouTube uploads for "<artist> mixtape", attributed; whether the search failed).
    Not part of the artist page: the search takes ~1 s, longer than the rest of the page."""
    try:
        entries = await _call("YouTube search failed", _ytdlp_search_blocking, f"{name} mixtape", 15)
    except ExtractionError:
        return [], True
    tracks = [t for t in (track_from_flat(e) for e in entries) if t and t.id not in top_ids]
    evidence = {e["id"]: flat_evidence(e) for e in entries if e.get("id")}
    known = {attribution.norm(name): (name, browse_id)}
    return await attribution.attribute(tracks, evidence, known=known), False


async def album(browse_id: str) -> s.AlbumPage:
    raw = await _call("Album lookup failed", lambda: _ytmusic().get_album(browse_id))
    arts = _artists(raw)
    artist_name = ", ".join(a["name"] for a in arts)
    thumbs = raw.get("thumbnails")
    tracks = [
        t for t in (
            track_from_ytm(i, fallback_thumbs=thumbs, album_name=raw.get("title"), album_id=browse_id, is_song=True)
            for i in raw.get("tracks", [])
        ) if t
    ]
    return s.AlbumPage(
        browse_id=browse_id,
        kind=_KIND.get(str(raw.get("type") or "album").lower(), "album"),  # type: ignore[arg-type]
        title=raw.get("title") or "",
        artist=artist_name,
        artist_id=arts[0].get("id") if arts else None,
        year=raw.get("year"),
        artwork_url=best_artwork(thumbs),
        description=raw.get("description"),
        track_count=int(raw.get("trackCount") or len(tracks)),
        duration=float(raw.get("duration_seconds") or sum(t.duration for t in tracks)),
        tracks=tracks,
    )


async def playlist(playlist_id: str, limit: int = 200) -> s.AlbumPage:
    pid = playlist_id[2:] if playlist_id.startswith("VL") else playlist_id
    raw = await _call("Playlist lookup failed", lambda: _ytmusic().get_playlist(pid, limit=limit))
    thumbs = raw.get("thumbnails")
    tracks = [t for t in (track_from_ytm(i, fallback_thumbs=thumbs) for i in raw.get("tracks", [])) if t]
    author = raw.get("author")
    author_name = author.get("name") if isinstance(author, dict) else (author or "")
    return s.AlbumPage(
        browse_id=pid,
        kind="playlist",
        title=raw.get("title") or "",
        artist=author_name or "",
        artist_id=author.get("id") if isinstance(author, dict) else None,
        year=str(raw["year"]) if raw.get("year") else None,
        artwork_url=best_artwork(thumbs, square=False),
        description=raw.get("description"),
        track_count=len(tracks),
        duration=sum(t.duration for t in tracks),
        tracks=tracks,
    )


# ---------------------------------------------------------------- track / related / lyrics

def _watch_blocking(video_id: str, limit: int, radio: bool = False) -> dict[str, Any]:
    return _ytmusic().get_watch_playlist(video_id, limit=limit, radio=radio)


async def track(video_id: str) -> s.Track:
    try:
        raw = await _call("Track lookup failed", _watch_blocking, video_id, 1)
        first = (raw.get("tracks") or [None])[0]
        if first and first.get("videoId") == video_id:
            parsed = track_from_ytm(first)
            if parsed:
                return parsed
    except ExtractionError:
        pass
    info = await video_info(video_id)
    title, artist = clean_title(info.title, info.channel)
    return s.Track(
        id=video_id, video_id=video_id, source="youtube", title=title, original_title=info.title,
        artist=artist or info.channel, duration=info.duration, artwork_url=s.proxy_url(info.thumbnail),
        labels=detect_labels(info.title, info.channel, info.description, info.duration, False),
    )


async def related(video_id: str, limit: int = 25) -> list[s.Track]:
    raw = await _call("Related lookup failed", _watch_blocking, video_id, limit, True)
    out: list[s.Track] = []
    for item in raw.get("tracks", []):
        if item.get("videoId") == video_id:
            continue
        t = track_from_ytm(item)
        if t:
            out.append(t)
    return out


def _lyrics_blocking(video_id: str) -> s.Lyrics | None:
    ytm = _ytmusic()
    browse_id = ytm.get_watch_playlist(video_id, limit=1).get("lyrics")
    if not browse_id:
        return None
    try:
        data = ytm.get_lyrics(browse_id, timestamps=True)
    except TypeError:
        data = ytm.get_lyrics(browse_id)
    if not data:
        return None
    lines = data.get("lyrics")
    if isinstance(lines, list):
        synced = [s.LyricLine(t=(l.start_time or 0) / 1000, text=l.text) for l in lines if getattr(l, "text", None)]
        return s.Lyrics(synced=synced or None, plain="\n".join(l.text for l in lines), source="ytmusic")
    return s.Lyrics(synced=None, plain=lines, source="ytmusic") if lines else None


async def lyrics(video_id: str) -> s.Lyrics | None:
    try:
        return await _call("Lyrics lookup failed", _lyrics_blocking, video_id)
    except ExtractionError:
        return None


# ---------------------------------------------------------------- yt-dlp video info + stream

def _video_info_blocking(video_id: str) -> s.VideoInfo:
    with _ydl() as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False, process=False)
    if not info:
        raise ValueError("no info returned")
    chapters = [
        s.MixtapeEntry(title=c.get("title") or "", start=float(c.get("start_time") or 0))
        for c in (info.get("chapters") or [])
    ]
    return s.VideoInfo(
        video_id=video_id,
        title=info.get("title") or "",
        channel=info.get("channel") or info.get("uploader") or "",
        duration=float(info.get("duration") or 0),
        description=info.get("description") or "",
        thumbnail=info.get("thumbnail"),
        chapters=chapters,
    )


async def video_info(video_id: str) -> s.VideoInfo:
    return await _call("Video lookup failed", _video_info_blocking, video_id)


@dataclass
class StreamInfo:
    url: str
    expires_at: float
    resolved_at: float = field(default_factory=time.time)
    # Unix time before which googlevideo answers 403 (pre-playback ad wait); 0 = no wait.
    available_at: float = 0.0
    content_type: str = "audio/mp4"
    headers: dict[str, str] = field(default_factory=dict)
    # dB relative to YouTube's loudness target (-14 LUFS); positive = louder. None = unknown
    # (yt-dlp paths, SoundCloud): the player then leaves the level alone.
    loudness_db: float | None = None


_CONTENT_TYPES = {"m4a": "audio/mp4", "mp4": "audio/mp4", "webm": "audio/webm", "opus": "audio/ogg"}


def _expiry(url: str) -> float:
    try:
        return float(parse_qs(urlparse(url).query)["expire"][0])
    except (KeyError, ValueError, IndexError):
        return time.time() + 3600


def _extract_stream(video_id: str, extractor_args: dict[str, Any]) -> dict[str, Any]:
    with _ydl({"format": YDL_FORMAT, "extractor_args": extractor_args}) as ydl:
        return ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)


def _stream_info(info: dict[str, Any] | None) -> StreamInfo:
    if not info or not info.get("url"):
        raise ValueError("no playable audio format")
    url = info["url"]
    available_at = float(info.get("available_at") or 0)
    headers = {k: v for k, v in (info.get("http_headers") or {}).items() if k.lower() in {"user-agent", "accept-language"}}
    return StreamInfo(
        url=url,
        expires_at=_expiry(url),
        content_type=_CONTENT_TYPES.get(str(info.get("ext")), "audio/mp4"),
        headers=headers,
        # yt-dlp sets available_at to "now" when there is no ad; only a future time means a wait.
        available_at=available_at if available_at > time.time() else 0.0,
    )


# ---------------------------------------------------------------- direct visionos resolve
# yt-dlp's visionos client needs no player JS, signature, n-param or PO token, so one innertube
# /player call returns playable URLs (~0.1 s). yt-dlp itself also downloads the ~1 MB watch page
# first (~1 s). `resolve_stream` tries this call first and falls back to yt-dlp on any failure.

_PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"
_VISITOR_URL = "https://www.youtube.com/sw.js_data"
_VISITOR_RE = re.compile(r'"(Cg[A-Za-z0-9_%-]{20,})"')
VISITOR_TTL = 6 * 3600
# Used only when yt-dlp's client table cannot be imported. Copied from yt-dlp 2026.10.26,
# yt_dlp/extractor/youtube/_base.py INNERTUBE_CLIENTS["visionos"].
_VISIONOS_FALLBACK = {
    "context": {"client": {
        "clientName": "VISIONOS", "clientVersion": "1.02", "deviceMake": "Apple", "deviceModel": "RealityDevice17,1",
        "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
        "osName": "visionOS", "osVersion": "26.5.23O471", "hl": "en",
    }},
    "name": 101,
}
# yt-dlp's audio quality order; a DRC (dynamic range compressed) stream ranks half a step lower.
_AUDIO_QUALITIES = ("AUDIO_QUALITY_ULTRALOW", "AUDIO_QUALITY_LOW", "AUDIO_QUALITY_MEDIUM", "AUDIO_QUALITY_HIGH")

_visionos: dict[str, Any] | None = None  # {} = the direct path is off (yt-dlp says visionos needs more now)
_visitor: tuple[str, float] | None = None  # (visitor data, valid until)
_direct_http: tuple[asyncio.AbstractEventLoop, httpx.AsyncClient] | None = None


class DirectResolveError(Exception):
    """The direct /player call gave no usable URL; yt-dlp takes over."""


def _load_visionos() -> dict[str, Any]:
    """The visionos client constants from the installed yt-dlp, so they follow yt-dlp upgrades."""
    try:
        from yt_dlp.extractor.youtube._base import INNERTUBE_CLIENTS
    except Exception:  # noqa: BLE001 - yt-dlp moved its internals: use the copied constants
        log.warning("yt-dlp client table not importable; using built-in visionos constants")
        return _VISIONOS_FALLBACK
    client = INNERTUBE_CLIENTS.get("visionos")
    if not client:
        return {}
    gvs = {getattr(k, "value", k): v for k, v in (client.get("GVS_PO_TOKEN_POLICY") or {}).items()}
    needs_more = (
        client.get("REQUIRE_JS_PLAYER")
        or client.get("REQUIRE_AUTH")
        or getattr(client.get("PLAYER_PO_TOKEN_POLICY"), "required", False)
        or getattr(gvs.get("https"), "required", False)
    )
    if needs_more:
        return {}
    return {"context": client["INNERTUBE_CONTEXT"], "name": client["INNERTUBE_CONTEXT_CLIENT_NAME"]}


def _direct_client() -> httpx.AsyncClient:
    """One keep-alive client per event loop (tests run several loops)."""
    global _direct_http
    loop = asyncio.get_running_loop()
    if _direct_http is None or _direct_http[0] is not loop:
        _direct_http = (loop, httpx.AsyncClient(
            timeout=httpx.Timeout(3.0),
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=4, keepalive_expiry=60.0),
        ))
    return _direct_http[1]


async def _visitor_data(http: httpx.AsyncClient, user_agent: str) -> str:
    """A visitor ID; without one the player answers LOGIN_REQUIRED (bot check)."""
    global _visitor
    if _visitor and _visitor[1] > time.time():
        return _visitor[0]
    resp = await http.get(_VISITOR_URL, headers={"User-Agent": user_agent})
    m = _VISITOR_RE.search(resp.text) if resp.status_code == 200 else None
    if not m:
        raise DirectResolveError(f"no visitor data (HTTP {resp.status_code})")
    _visitor = (unquote(m.group(1)), time.time() + VISITOR_TTL)
    return _visitor[0]


def _audio_rank(fmt: dict[str, Any]) -> tuple[int, float, int]:
    """yt-dlp's order: audio track language (original, then default), then quality, then bitrate."""
    track = fmt.get("audioTrack") or {}
    name = (track.get("displayName") or "").lower()
    lang = -10 if "descriptive" in name else 10 if "original" in name else 5 if track.get("audioIsDefault") else -1
    q = fmt.get("audioQuality")
    quality = (_AUDIO_QUALITIES.index(q) if q in _AUDIO_QUALITIES else -1) - bool(fmt.get("isDrc")) / 2
    return lang, quality, int(fmt.get("averageBitrate") or fmt.get("bitrate") or 0)


def _pick_audio(data: dict[str, Any]) -> dict[str, Any]:
    """The format YDL_FORMAT's first choice picks: the best audio-only m4a over https.

    Only the m4a half is mirrored (Safari needs it); anything else is left to yt-dlp.
    """
    if (data.get("videoDetails") or {}).get("isLive"):
        raise DirectResolveError("live stream")
    audio = [
        f for f in (data.get("streamingData") or {}).get("adaptiveFormats") or []
        if str(f.get("mimeType", "")).startswith("audio/mp4") and not f.get("drmFamilies")
    ]
    if not audio:
        raise DirectResolveError("no m4a audio format")
    best = max(audio, key=_audio_rank)
    url = best.get("url")
    if not url:  # signatureCipher / cipher: needs the player JS
        raise DirectResolveError("format needs a signature")
    if "n" in parse_qs(urlparse(url).query):  # an unsolved n-param is throttled to a trickle
        raise DirectResolveError("format needs the n-param solved")
    return best


# A track's loudness offset outside this range is a bad value, not a real master.
_LOUDNESS_LIMIT = 40.0


def _loudness(data: dict[str, Any], fmt: dict[str, Any]) -> float | None:
    """Loudness of the picked format in dB over YouTube's target; None when the answer has none.

    Order: the format's own `loudnessDb`, then `audioConfig.loudnessDb`, then the absolute
    `trackAbsoluteLoudnessLkfs` minus `loudnessTargetLkfs`. `perceptualLoudnessDb` is absolute
    LKFS (not relative), so it is never used.
    """
    audio = (data.get("playerConfig") or {}).get("audioConfig") or {}
    candidates = [fmt.get("loudnessDb"), audio.get("loudnessDb")]
    absolute, target = audio.get("trackAbsoluteLoudnessLkfs"), audio.get("loudnessTargetLkfs", -14)
    if isinstance(absolute, (int, float)) and isinstance(target, (int, float)):
        candidates.append(absolute - target)
    for value in candidates:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and abs(value) <= _LOUDNESS_LIMIT:
            return round(float(value), 2)
    return None


# videoId -> loudness offset seen in a direct /player answer, so a resolve that yt-dlp won
# (yt-dlp exposes no loudness) can still be leveled.
_loudness_seen: dict[str, float] = {}
_LOUDNESS_SEEN_MAX = 2048
LOUDNESS_FETCH_SECONDS = 5.0  # the background /player call of `fetch_loudness`


def _remember_loudness(video_id: str, data: dict[str, Any], fmt: dict[str, Any] | None) -> float | None:
    """The answer's loudness for `fmt` (or the player-wide value), remembered for `video_id`."""
    value = _loudness(data, fmt or {})
    if value is not None:
        if len(_loudness_seen) >= _LOUDNESS_SEEN_MAX:
            _loudness_seen.pop(next(iter(_loudness_seen)))
        _loudness_seen[video_id] = value
    return value


async def _player(video_id: str, client: dict[str, Any]) -> dict[str, Any]:
    """One visionos /player call; raises unless the video is playable. Records its loudness."""
    global _visitor
    ctx = client["context"]
    user_agent = ctx["client"]["userAgent"]
    http = _direct_client()
    visitor = await _visitor_data(http, user_agent)
    resp = await http.post(
        _PLAYER_URL,
        json={"context": ctx, "videoId": video_id, "contentCheckOk": True, "racyCheckOk": True},
        headers={
            "User-Agent": user_agent,
            "X-YouTube-Client-Name": str(client["name"]),
            "X-YouTube-Client-Version": ctx["client"]["clientVersion"],
            "X-Goog-Visitor-Id": visitor,
            "Origin": "https://www.youtube.com",
        },
    )
    if resp.status_code != 200:  # e.g. Google's "Sorry" 403 page (not JSON)
        _visitor = None
        raise DirectResolveError(f"player HTTP {resp.status_code}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise DirectResolveError("player answer is not JSON") from exc
    playability = data.get("playabilityStatus") or {}
    if _is_age_gate(playability):
        details = data.get("videoDetails") or {}
        raise AgeRestrictedError(
            f"{playability.get('status')}: {playability.get('reason', '')}"[:200],
            title=details.get("title") or "", author=details.get("author") or "",
            duration=float(details["lengthSeconds"]) if str(details.get("lengthSeconds", "")).isdigit() else None,
        )
    if playability.get("status") != "OK":
        if playability.get("status") == "LOGIN_REQUIRED":
            _visitor = None  # maybe a stale visitor ID: fetch a new one next time
        raise DirectResolveError(f"{playability.get('status')}: {playability.get('reason', '')}"[:200])
    try:
        fmt: dict[str, Any] | None = _pick_audio(data)
    except DirectResolveError:
        fmt = None  # unusable for playback here, but its loudness still levels yt-dlp's URL
    _remember_loudness(video_id, data, fmt)
    return data


async def _direct_once(video_id: str, client: dict[str, Any]) -> StreamInfo:
    data = await _player(video_id, client)
    fmt = _pick_audio(data)
    url = fmt["url"]
    return StreamInfo(
        url=url, expires_at=_expiry(url), content_type="audio/mp4",
        headers={"User-Agent": client["context"]["client"]["userAgent"]},
        loudness_db=_loudness(data, fmt),
    )


async def _visionos_client() -> dict[str, Any]:
    global _visionos
    if _visionos is None:
        _visionos = await run_in_threadpool(_load_visionos)  # imports yt_dlp once (~0.1 s)
    if not _visionos:
        raise DirectResolveError("visionos client unavailable in this yt-dlp")
    return _visionos


async def _direct_resolve(video_id: str) -> StreamInfo:
    """One direct visionos call (no time box of its own: `_race_fast` cancels it)."""
    return await _direct_once(video_id, await _visionos_client())


async def fetch_loudness(video_id: str) -> float | None:
    """The track's loudness offset from one direct /player call (None when unknown; never raises).

    For a URL yt-dlp resolved: `stream.py` runs this in the background and patches the cached
    StreamInfo, so the next /prepare levels the track.
    """
    if video_id in _loudness_seen:
        return _loudness_seen[video_id]
    try:
        async with asyncio.timeout(LOUDNESS_FETCH_SECONDS):
            await _player(video_id, await _visionos_client())
    except Exception as exc:
        log.info("loudness fetch failed for %s: %s", video_id, str(exc)[:200] or type(exc).__name__)
    return _loudness_seen.get(video_id)


def _age_checked(exc: ExtractionError) -> ExtractionError:
    """yt-dlp's "Sign in to confirm your age" as an `AgeRestrictedError`; other errors unchanged."""
    if not isinstance(exc, AgeRestrictedError) and "confirm your age" in str(exc).lower():
        return AgeRestrictedError("Sign in to confirm your age")
    return exc


async def _ytdlp_fast(video_id: str) -> StreamInfo:
    try:
        info = _stream_info(await _call("Fast resolve failed", _extract_stream, video_id, _FAST_RESOLVE_ARGS))
    except ExtractionError as exc:
        raise _age_checked(exc) from exc
    info.loudness_db = _loudness_seen.get(video_id)  # yt-dlp has none; a direct answer may have had it
    return info


async def _race_fast(video_id: str) -> StreamInfo:
    """Hedged race of the visionos paths; the first valid result wins and the rest are cancelled.

    t=0 direct call; DIRECT_HEDGE_SECONDS a second direct call; YTDLP_HEDGE_SECONDS yt-dlp's
    visionos client, which gets FAST_RESOLVE_SECONDS. A failed direct call (403, LOGIN_REQUIRED,
    signature, ...) starts yt-dlp at once, and a definite answer (DirectResolveError) also cancels
    the second direct call. Raises when every started path failed or yt-dlp's time ran out.
    """
    loop = asyncio.get_running_loop()
    now = loop.time()
    hedge_at: float | None = now + DIRECT_HEDGE_SECONDS
    ytdlp_at: float | None = now + YTDLP_HEDGE_SECONDS
    deadline: float | None = None  # set when yt-dlp starts
    running: dict[asyncio.Future[StreamInfo], str] = {}
    error: BaseException = TimeoutError("visionos paths timed out")

    def start(kind: str) -> None:
        running[asyncio.ensure_future(_direct_resolve(video_id) if kind == "direct" else _ytdlp_fast(video_id))] = kind

    start("direct")
    try:
        while True:
            now = loop.time()
            if hedge_at is not None and now >= hedge_at:
                hedge_at = None
                log.info("direct resolve of %s slow, starting a second call", video_id)
                start("direct")
            if ytdlp_at is not None and (now >= ytdlp_at or not running):
                ytdlp_at, deadline = None, now + FAST_RESOLVE_SECONDS
                start("ytdlp")
            if deadline is not None and (now >= deadline or not running):
                raise error
            wake = min(t for t in (hedge_at, ytdlp_at, deadline) if t is not None)
            done, _ = await asyncio.wait(running, timeout=max(wake - now, 0), return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                kind = running.pop(task)
                exc = task.exception()
                if exc is None:
                    return task.result()
                if isinstance(exc, AgeRestrictedError):
                    raise exc  # no client gets past an age gate without an account
                error = exc
                log.info("%s resolve failed for %s: %s", kind, video_id, str(exc)[:200] or type(exc).__name__)
                if kind == "direct":
                    ytdlp_at = loop.time() if ytdlp_at is not None else None
                    if isinstance(exc, DirectResolveError):
                        hedge_at = None
    finally:
        for task in running:  # a cancelled yt-dlp call finishes in its thread; the result is dropped
            task.cancel()
            task.add_done_callback(lambda t: t.cancelled() or t.exception())


async def resolve_stream(video_id: str) -> StreamInfo:
    """The visionos race (`_race_fast`), then yt-dlp's default clients.

    Raises `AgeRestrictedError` for an age-gated video (`stream.py` then plays a stand-in upload).
    """
    try:
        info = await _race_fast(video_id)
    except AgeRestrictedError:
        raise
    except Exception as exc:  # e.g. visionos offered no progressive audio, or hung
        log.info("fast resolve failed for %s, using default clients: %s", video_id, str(exc)[:200] or type(exc).__name__)
        try:
            info = await _call("Stream resolve failed", lambda: _stream_info(_extract_stream(video_id, _FALLBACK_RESOLVE_ARGS)))
        except ExtractionError as exc2:
            raise _age_checked(exc2) from exc2
        info.loudness_db = _loudness_seen.get(video_id)
    return info


async def search_songs(query: str) -> list[s.Track]:
    """YT Music song results only (playlist importer; also used for ISRC lookups)."""
    raw = await _call("YT Music song search failed", _ytm_search_blocking, query, "songs")
    return [t for t in (track_from_ytm(i, is_song=True) for i in raw) if t]


async def search_videos(query: str) -> list[s.Track]:
    """YT Music video results (official videos and uploads; playlist importer fallback)."""
    raw = await _call("YT Music video search failed", _ytm_search_blocking, query, "videos")
    return [t for t in (track_from_ytm(i, is_song=False) for i in raw) if t]


@dataclass(frozen=True)
class ImportItem:
    """One entry of a YouTube playlist being imported. `track` is None when the video is gone."""

    track: s.Track | None
    title: str
    artist: str
    duration: float | None
    official_song: bool  # a YT Music song (ATV): imported as-is
    loose_artist: bool  # `artist` is only the uploader's channel name


def _import_item(item: dict[str, Any], thumbs: list[dict[str, Any]] | None) -> ImportItem:
    available = bool(item.get("videoId")) and item.get("isAvailable") is not False
    track = track_from_ytm(item, fallback_thumbs=thumbs) if available else None
    vtype = item.get("videoType")
    arts = _artists(item)
    channel = arts[0]["name"] if arts else ""
    raw = item.get("title") or ""
    if vtype == "MUSIC_VIDEO_TYPE_ATV" and track:
        return ImportItem(track, track.title, track.artist, track.duration or None, True, False)
    title, artist = clean_title(raw, channel)
    split = bool(raw) and attribution.norm(artist) != attribution.norm(clean_channel(channel))
    loose = not split and vtype not in _OFFICIAL_TYPES
    duration = parse_duration(item.get("duration_seconds") or item.get("duration")) or None
    return ImportItem(track, title, artist, duration, False, loose)


async def playlist_items(playlist_id: str) -> tuple[str, list[ImportItem]]:
    """Every entry of a playlist (no length cap), unavailable ones included, in order."""
    pid = playlist_id[2:] if playlist_id.startswith("VL") else playlist_id
    raw = await _call("Playlist lookup failed", lambda: _ytmusic().get_playlist(pid, limit=None))
    thumbs = raw.get("thumbnails")
    items = [_import_item(i, thumbs) for i in raw.get("tracks") or [] if i.get("videoId") or i.get("title")]
    return raw.get("title") or "", items


async def video_item(video_id: str) -> ImportItem | None:
    """One video as a playlist import entry (Google Takeout playlists list only video ids).
    None when the video is gone or cannot be looked up."""
    try:
        raw = await _call("Track lookup failed", _watch_blocking, video_id, 1)
    except ExtractionError:
        raw = {}
    first = (raw.get("tracks") or [None])[0]
    if first and first.get("videoId") == video_id:
        return _import_item(first, None)
    try:
        info = await video_info(video_id)
    except ExtractionError:
        return None
    title, artist = clean_title(info.title, info.channel)
    loose = attribution.norm(artist) == attribution.norm(clean_channel(info.channel))
    track = s.Track(
        id=video_id, video_id=video_id, source="youtube", title=title, original_title=info.title,
        artist=artist or info.channel, duration=info.duration, artwork_url=s.proxy_url(info.thumbnail),
        labels=detect_labels(info.title, info.channel, info.description, info.duration, False),
    )
    return ImportItem(track, title, artist or info.channel, info.duration or None, False, loose)


# ---------------------------------------------------------------- unofficial releases

def _flat_candidate(e: dict[str, Any]) -> Candidate | None:
    if not e.get("id"):
        return None
    return Candidate(
        id=e["id"],
        title=e.get("title") or "",
        channel=e.get("channel") or e.get("uploader") or "",
        duration=float(e["duration"]) if e.get("duration") else None,
        track=track_from_flat(e),
    )


def _ytm_candidate(i: dict[str, Any]) -> Candidate | None:
    if not i.get("videoId"):
        return None
    track = track_from_ytm(i)
    return Candidate(
        id=i["videoId"],
        title=i.get("title") or "",
        channel=" ".join(a["name"] for a in _artists(i)),
        duration=track.duration if track and track.duration else None,
        track=track,
    )


async def find_full_video_candidates(artist: str, title: str) -> list[Candidate]:
    """yt-dlp results for "<artist> <title> full mixtape" and "... mixtape", deduped by id."""
    queries = [f"{artist} {title} full mixtape", f"{artist} {title} mixtape"]
    results = await asyncio.gather(*(_call("YouTube search failed", _ytdlp_search_blocking, q, 10) for q in queries))
    seen: set[str] = set()
    out: list[Candidate] = []
    for e in (e for r in results for e in r):
        c = _flat_candidate(e)
        if c and c.id not in seen:
            seen.add(c.id)
            out.append(c)
    return out


async def search_track_candidates(query: str, source: str) -> list[Candidate]:
    """Per-track candidates: source "ytdlp" (plain YouTube) or "ytm_videos" (YT Music videos filter)."""
    if source == "ytdlp":
        raw = await _call("YouTube search failed", _ytdlp_search_blocking, query, 8)
        return [c for c in map(_flat_candidate, raw) if c]
    raw = await _call("YT Music video search failed", _ytm_search_blocking, query, "videos")
    return [c for c in map(_ytm_candidate, raw[:8]) if c]


async def search_albums(query: str) -> list[s.AlbumSummary]:
    raw = await _call("YT Music album search failed", _ytm_search_blocking, query, "albums")
    return [a for a in map(_album_summary, raw) if a]
