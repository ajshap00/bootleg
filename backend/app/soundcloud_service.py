"""SoundCloud catalog source: the only module that talks to SoundCloud (api-v2 and its media CDN).

Uses the public web client's `client_id` (scraped from soundcloud.com, like yt-dlp does). Only
"playable" uploads are exposed: no DRM (encrypted HLS), no Go+ 30 s previews (`policy == "SNIP"`
or a `snipped` transcoding), and at least one plain HLS or progressive transcoding we can serve.
Ids are `sc:<numeric track id>` everywhere (`Track.id` and `Track.videoId`); sets are `sc:<set id>`.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urljoin, urlparse

import httpx

from . import attribution
from . import schemas as s
from .cache import TTLCache
from .db import run_db
from .external_cache import read_cache, write_cache
from .titles import clean_title, detect_labels
from .unofficial_match import Candidate
from .youtube_service import ExtractionError, StreamInfo

log = logging.getLogger("bootleg.soundcloud")

API = "https://api-v2.soundcloud.com"
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
SEARCH_SECONDS = 3.0  # each call of /api/search/soundcloud
HYDRATE_BATCH = 50  # /tracks?ids= accepts up to 50 ids
HEAD_CONCURRENCY = 16
ID_RE = re.compile(r"sc:(\d{1,20})")
_CLIENT_ID_KEY = "soundcloud:client_id"
_CLIENT_ID_TTL = timedelta(days=7)
_YTDLP_CLIENT_ID = Path.home() / ".cache" / "yt-dlp" / "soundcloud" / "client_id.json"
_CLIENT_ID_RE = re.compile(r'client_id\s*:\s*"([0-9a-zA-Z]{32})"')
_SCRIPT_RE = re.compile(r'<script[^>]+src="([^"]+)"')
_PLAYABLE_PROTOCOLS = {"hls", "progressive"}
_BLOCKED_POLICIES = {"SNIP", "BLOCK"}


class SoundCloudError(ExtractionError):
    """A SoundCloud call failed or the upload cannot be played."""

    expired = False  # a media URL answered 403/410: re-sign and retry

    def __init__(self, what: str, cause: BaseException | str | None = None) -> None:
        detail = f"{what}: {str(cause).strip().splitlines()[-1][:200]}" if cause else what
        self.message = f"{detail} (SoundCloud)"
        Exception.__init__(self, self.message)


# ---------------------------------------------------------------- HTTP + client_id

_http: httpx.AsyncClient | None = None
_media: httpx.AsyncClient | None = None
CLIENT_ID_REFRESH_SECONDS = 300  # at most one soundcloud.com scrape per 5 minutes


def _client(connections: int) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(15.0, read=30.0),
        limits=httpx.Limits(max_connections=connections, max_keepalive_connections=connections // 2),
        follow_redirects=True,
    )


def http() -> httpx.AsyncClient:
    """api-v2 and soundcloud.com client (tests replace `_http` with one on a MockTransport).

    Separate from `media()` so segment downloads can never starve searches, plans and re-signs."""
    global _http
    if _http is None:
        _http = _client(16)
    return _http


def media() -> httpx.AsyncClient:
    """Media CDN client: playlists, init segments, segment HEADs and GETs."""
    global _media
    if _media is None:
        _media = _client(32)
    return _media


_client_id: str | None = None
_client_id_lock: asyncio.Lock | None = None
_last_refresh = float("-inf")  # time.monotonic() of the last scrape


def _seed_client_id() -> str | None:
    """Our cached id, else the one yt-dlp's SoundCloud extractor cached on this machine."""
    stored = read_cache(_CLIENT_ID_KEY, _CLIENT_ID_TTL)
    if isinstance(stored, str) and stored:
        return stored
    try:
        data = json.loads(_YTDLP_CLIENT_ID.read_text())["data"]
        return data if isinstance(data, str) and re.fullmatch(r"[0-9a-zA-Z]{32}", data) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


async def _scrape_client_id() -> str:
    """The id embedded in soundcloud.com's JS bundles (newest bundle last, like yt-dlp)."""
    page = await http().get("https://soundcloud.com/")
    scripts = _SCRIPT_RE.findall(page.text)
    for src in reversed(scripts):
        js = await http().get(urljoin("https://soundcloud.com/", src))
        m = _CLIENT_ID_RE.search(js.text)
        if m:
            return m.group(1)
    raise SoundCloudError("SoundCloud client_id not found")


async def client_id(refresh: bool = False, stale: str | None = None) -> str:
    """Memory, then cache, then a scrape. Refreshes are single-flight (a caller whose `stale` id
    was already replaced just gets the new one) and rate-limited to one scrape per
    CLIENT_ID_REFRESH_SECONDS: inside that window the current id is returned as is."""
    global _client_id, _client_id_lock, _last_refresh
    if _client_id and not refresh:
        return _client_id
    if _client_id_lock is None:
        _client_id_lock = asyncio.Lock()
    async with _client_id_lock:
        if refresh and _client_id and _client_id != stale:
            return _client_id
        if refresh and _client_id and time.monotonic() - _last_refresh < CLIENT_ID_REFRESH_SECONDS:
            return _client_id
        if not refresh:
            _client_id = _client_id or await run_db(_seed_client_id)
            if _client_id:
                return _client_id
        _last_refresh = time.monotonic()
        try:
            fresh = await _scrape_client_id()
        except httpx.HTTPError as exc:
            raise SoundCloudError("SoundCloud client_id refresh failed", exc) from exc
        _client_id = fresh
        await run_db(write_cache, _CLIENT_ID_KEY, fresh)
        return fresh


async def _api(path: str, **params: Any) -> Any:
    """GET an api-v2 path (or absolute api-v2 URL) as JSON. Only a 401 (invalid client_id)
    triggers a refresh, once, and the refresh itself is rate-limited; a 403 (geo block, private
    or label-restricted track) is just an error."""
    url = path if path.startswith("http") else API + path
    for attempt in (0, 1):
        cid = await client_id()
        try:
            r = await http().get(url, params={**params, "client_id": cid})
        except httpx.HTTPError as exc:
            raise SoundCloudError("SoundCloud request failed", exc) from exc
        if r.status_code == 401 and attempt == 0:
            if await client_id(refresh=True, stale=cid) == cid:
                break  # rate-limited: no new id to try
            continue
        if r.status_code == 404:
            raise SoundCloudError("SoundCloud item not found")
        if r.status_code >= 400:
            raise SoundCloudError(f"SoundCloud answered HTTP {r.status_code}")
        try:
            return r.json()
        except ValueError as exc:
            raise SoundCloudError("SoundCloud sent invalid JSON", exc) from exc
    raise SoundCloudError("SoundCloud refused the client_id")


# ---------------------------------------------------------------- playability + mapping

def _rank(tc: dict[str, Any]) -> int | None:
    """Quality rank of a transcoding we can serve (lower is better), None when unusable.

    AAC 160k (HLS fMP4) > MP3 128k progressive > MP3 128k HLS > AAC 96k (HLS fMP4).
    """
    fmt = tc.get("format") or {}
    proto, preset, mime = fmt.get("protocol"), str(tc.get("preset") or ""), str(fmt.get("mime_type") or "")
    if proto not in _PLAYABLE_PROTOCOLS or tc.get("snipped") or not tc.get("url"):
        return None
    if preset.startswith("aac_160") and proto == "hls" and mime.startswith("audio/mp4"):
        return 0
    if preset.startswith("mp3_") and mime.startswith("audio/mpeg"):
        return 1 if proto == "progressive" else 2
    if preset.startswith("aac_96") and proto == "hls" and mime.startswith("audio/mp4"):
        return 3
    return None


def best_transcoding(t: dict[str, Any]) -> dict[str, Any] | None:
    """The transcoding to stream, or None when the track is not playable here."""
    if t.get("kind", "track") != "track" or not t.get("id"):
        return None
    if t.get("policy") in _BLOCKED_POLICIES or t.get("streamable") is False:
        return None
    ranked = [(r, tc) for tc in (t.get("media") or {}).get("transcodings") or [] if (r := _rank(tc)) is not None]
    return min(ranked, key=lambda x: x[0])[1] if ranked else None


def playable(t: dict[str, Any]) -> bool:
    return best_transcoding(t) is not None


def artwork(url: str | None) -> str | None:
    """Largest artwork (500x500) through the image proxy."""
    if not url:
        return None
    return s.proxy_url(url.replace("-large.", "-t500x500."))


def credited_artist(t: dict[str, Any]) -> str:
    pub = t.get("publisher_metadata") or {}
    return (pub.get("artist") or "").strip() or ((t.get("user") or {}).get("username") or "").strip()


def evidence(t: dict[str, Any]) -> attribution.Evidence:
    """Attribution evidence: the credited artist or uploader counts as an artist channel when the
    account is verified or the upload carries label (publisher) metadata."""
    user = t.get("user") or {}
    pub = t.get("publisher_metadata") or {}
    ev = attribution.Evidence(channel=credited_artist(t), description=t.get("description") or "",
                              artist_channel=bool(user.get("verified") or pub.get("artist")))
    if t.get("id"):
        attribution.remember(f"sc:{t['id']}", ev)  # for tracks recorded later (history, likes, playlists)
    return ev


def track_from_sc(t: dict[str, Any], album: str | None = None) -> s.Track | None:
    """Map an api-v2 track to a Track (None when not playable)."""
    if not playable(t):
        return None
    sid = f"sc:{t['id']}"
    raw_title = (t.get("title") or "").strip()
    uploader = credited_artist(t)
    title, artist = clean_title(raw_title, uploader)
    duration = float(t.get("full_duration") or t.get("duration") or 0) / 1000
    art = t.get("artwork_url") or (t.get("user") or {}).get("avatar_url")
    return s.Track(
        id=sid,
        video_id=sid,
        source="soundcloud",
        title=title or raw_title,
        original_title=raw_title,
        artist=artist or uploader,
        album=album,
        duration=duration,
        artwork_url=artwork(art),
        labels=detect_labels(raw_title, uploader, t.get("description") or "", duration, False),
        views=t.get("playback_count"),
    )


async def tracks_from(raws: list[dict[str, Any]], album: str | None = None) -> list[s.Track]:
    """Playable tracks of `raws`, credited to a confirmed artist when the cache knows one."""
    pairs = [(tr, raw) for raw in raws if (tr := track_from_sc(raw, album))]
    return await attribution.attribute([tr for tr, _ in pairs], {tr.video_id: evidence(raw) for tr, raw in pairs})


def set_summary(p: dict[str, Any]) -> s.YtPlaylistSummary | None:
    """A set as a playlist card: `playlistId = "sc:<id>"` opens through /api/ytplaylist."""
    if p.get("kind") != "playlist" or not p.get("id") or not p.get("track_count"):
        return None
    art = p.get("artwork_url") or next((t.get("artwork_url") for t in p.get("tracks") or [] if t.get("artwork_url")), None)
    count = p.get("track_count") or 0
    return s.YtPlaylistSummary(
        playlist_id=f"sc:{p['id']}",
        title=p.get("title") or "",
        author=(p.get("user") or {}).get("username"),
        artwork_url=artwork(art),
        count=f"{count} song{'s' if count != 1 else ''}",
    )


def sc_id(value: str) -> str:
    """Numeric id of "sc:<id>" (raises SoundCloudError for anything else)."""
    m = ID_RE.fullmatch(value)
    if not m:
        raise SoundCloudError("not a SoundCloud id")
    return m.group(1)


# ---------------------------------------------------------------- search / lookups

async def search_raw(kind: str, query: str, limit: int = 20) -> list[dict[str, Any]]:
    """api-v2 `/search/tracks` or `/search/playlists` collection."""
    data = await _api(f"/search/{kind}", q=query, limit=limit)
    return [x for x in (data or {}).get("collection") or [] if isinstance(x, dict)]


async def search_tracks(query: str, limit: int = 20) -> list[s.Track]:
    return await tracks_from(await search_raw("tracks", query, limit))


async def search_with_evidence(query: str, limit: int = 20) -> list[tuple[s.Track, attribution.Evidence]]:
    """Playable tracks with their attribution evidence, not yet attributed (the caller merges sources)."""
    return [(tr, evidence(raw)) for raw in await search_raw("tracks", query, limit) if (tr := track_from_sc(raw))]


async def search(query: str) -> tuple[list[s.Track], list[s.YtPlaylistSummary], bool]:
    """Tracks and sets for the search page, each call time-boxed; (tracks, sets, degraded)."""

    async def boxed(kind: str, limit: int) -> list[dict[str, Any]]:
        try:
            return await asyncio.wait_for(search_raw(kind, query, limit), SEARCH_SECONDS)
        except TimeoutError as exc:
            raise SoundCloudError("SoundCloud search timed out") from exc

    raw_tracks, raw_sets = await asyncio.gather(boxed("tracks", 20), boxed("playlists", 10), return_exceptions=True)
    degraded = False
    tracks: list[s.Track] = []
    sets: list[s.YtPlaylistSummary] = []
    if isinstance(raw_tracks, BaseException):
        log.info("SoundCloud track search failed for %r: %s", query, raw_tracks)
        degraded = True
    else:
        tracks = await tracks_from(raw_tracks)
    if isinstance(raw_sets, BaseException):
        log.info("SoundCloud set search failed for %r: %s", query, raw_sets)
        degraded = True
    else:
        sets = [p for p in map(set_summary, raw_sets) if p]
    return tracks, sets, degraded


_track_cache: TTLCache[dict[str, Any]] = TTLCache(60)  # deciding the stream kind, then planning it


async def raw_track(track_id: str) -> dict[str, Any]:
    return await _track_cache.get_or_set(track_id, lambda: _api(f"/tracks/{sc_id(track_id)}"))


async def hydrate(tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Full track objects for a set's `tracks` (only the first few come inline in full), in order."""
    missing = [str(t["id"]) for t in tracks if t.get("id") and "media" not in t]
    full: dict[int, dict[str, Any]] = {t["id"]: t for t in tracks if t.get("id") and "media" in t}
    batches = [missing[i:i + HYDRATE_BATCH] for i in range(0, len(missing), HYDRATE_BATCH)]
    for got in await asyncio.gather(*(_api("/tracks", ids=",".join(b)) for b in batches)):
        for t in got or []:
            if isinstance(t, dict) and t.get("id"):
                full[t["id"]] = t
    return [full[t["id"]] for t in tracks if t.get("id") in full]


async def set_tracks(set_id: str) -> tuple[dict[str, Any], list[s.Track]]:
    """(raw set, its playable tracks)."""
    raw = await _api(f"/playlists/{sc_id(set_id)}")
    full = await hydrate(raw.get("tracks") or [])
    title = raw.get("title") or None
    return raw, await tracks_from(full, album=title)


async def resolve_set(url: str) -> tuple[str, list[s.Track], list[str]]:
    """A set (playlist or album) page URL: (title, its playable tracks in order, titles of the rest).
    Raises SoundCloudError when the URL is not a set."""
    raw = await _api("/resolve", url=url)
    if not isinstance(raw, dict) or raw.get("kind") != "playlist":
        raise SoundCloudError("not a SoundCloud playlist")
    listed = [t for t in raw.get("tracks") or [] if isinstance(t, dict) and t.get("id")]
    title = (raw.get("title") or "").strip()
    album = title if str(raw.get("set_type") or "") in _SET_KIND else None
    full = await hydrate(listed)
    tracks = await tracks_from(full, album=album)
    got = {t.video_id for t in tracks}
    by_id = {t["id"]: t for t in full}
    missing = [
        (by_id.get(t["id"]) or t).get("title") or f"SoundCloud track {t['id']}"
        for t in listed if f"sc:{t['id']}" not in got
    ]
    return title, tracks, missing


_SET_KIND = {"album": "album", "ep": "ep", "single": "single"}


async def set_page(set_id: str) -> s.AlbumPage:
    raw, tracks = await set_tracks(set_id)
    art = raw.get("artwork_url") or next((t.artwork_url for t in tracks if t.artwork_url), None)
    return s.AlbumPage(
        browse_id=set_id,
        kind=_SET_KIND.get(str(raw.get("set_type") or ""), "playlist"),  # type: ignore[arg-type]
        title=raw.get("title") or "",
        artist=credited_artist(raw),
        year=(raw.get("release_date") or raw.get("display_date") or raw.get("created_at") or "")[:4] or None,
        artwork_url=artwork(art) if art and not art.startswith("/api/img") else art,
        description=raw.get("description") or None,
        track_count=len(tracks),
        duration=sum(t.duration for t in tracks),
        tracks=tracks,
    )


async def track(track_id: str) -> s.Track:
    t = track_from_sc(await raw_track(track_id))
    if t is None:
        raise SoundCloudError("SoundCloud track is not playable (preview-only or DRM)")
    return t


async def related(track_id: str, limit: int = 25) -> list[s.Track]:
    data = await _api(f"/tracks/{sc_id(track_id)}/related", limit=limit)
    return await tracks_from((data or {}).get("collection") or [])


async def video_info(track_id: str) -> s.VideoInfo:
    """Title/uploader/duration/description for mixtape detection (description timestamps)."""
    t = await raw_track(track_id)
    return s.VideoInfo(
        video_id=track_id,
        title=t.get("title") or "",
        channel=credited_artist(t),
        duration=float(t.get("full_duration") or t.get("duration") or 0) / 1000,
        description=t.get("description") or "",
        thumbnail=(t.get("artwork_url") or "").replace("-large.", "-t500x500.") or None,
    )


# ---------------------------------------------------------------- unofficial releases / imports

def candidate(t: dict[str, Any]) -> Candidate | None:
    """A playable track as a match candidate (channel = uploader + credited artist)."""
    track = track_from_sc(t)
    if track is None:
        return None
    user = (t.get("user") or {}).get("username") or ""
    pub = (t.get("publisher_metadata") or {}).get("artist") or ""
    return Candidate(id=track.id, title=t.get("title") or "", channel=f"{user} {pub}".strip(),
                     duration=track.duration or None, track=track)


async def track_candidates(query: str, limit: int = 10) -> list[Candidate]:
    return [c for c in map(candidate, await search_raw("tracks", query, limit)) if c]


async def set_candidates(query: str, limit: int = 10) -> list[dict[str, Any]]:
    return await search_raw("playlists", query, limit)


# ---------------------------------------------------------------- streaming

@dataclass
class HlsPlan:
    """Everything needed to assemble an HLS rendition into one file."""

    init: bytes  # EXT-X-MAP init segment (b"" for raw MP3 segments)
    urls: list[str]
    durations: list[float]  # EXTINF seconds
    sizes: list[int]  # Content-Length of each segment
    content_type: str  # audio/mp4 or audio/mpeg
    expires_at: float
    prefetched: dict[int, bytes] = field(default_factory=dict)  # bodies fetched to learn their size

    @property
    def duration(self) -> float:
        return sum(self.durations)


def _policy_expiry(url: str) -> float | None:
    """Expiry of a CloudFront-signed URL (`Policy` DateLessThan, else `expires`)."""
    q = parse_qs(urlparse(url).query)
    try:
        if "Policy" in q:
            raw = q["Policy"][0].replace("-", "+").replace("_", "=").replace("~", "/")
            doc = json.loads(base64.b64decode(raw + "=" * (-len(raw) % 4)))
            return float(doc["Statement"][0]["Condition"]["DateLessThan"]["AWS:EpochTime"])
        if "expires" in q:
            return float(q["expires"][0])
    except (ValueError, KeyError, IndexError, TypeError):
        return None
    return None


async def _signed_url(t: dict[str, Any], tc: dict[str, Any]) -> str:
    data = await _api(tc["url"], track_authorization=t.get("track_authorization") or "")
    url = (data or {}).get("url")
    if not url:
        raise SoundCloudError("SoundCloud stream URL missing")
    return url


async def get_bytes(url: str) -> bytes:
    """GET a media URL (segment or init); 403/410 raise SoundCloudError with `expired = True`."""
    try:
        r = await media().get(url)
    except httpx.HTTPError as exc:
        raise SoundCloudError("SoundCloud media fetch failed", exc) from exc
    if r.status_code != 200:
        err = SoundCloudError(f"SoundCloud media answered HTTP {r.status_code}")
        err.expired = r.status_code in (403, 410)
        raise err
    return r.content


async def _head_size(url: str, sem: asyncio.Semaphore) -> int | None:
    async with sem:
        try:
            r = await media().head(url)
        except httpx.HTTPError:
            return None
    length = r.headers.get("content-length")
    return int(length) if r.status_code == 200 and length and length.isdigit() else None


def parse_m3u8(text: str, base: str) -> tuple[str | None, list[str], list[float]]:
    """(init URL, segment URLs, EXTINF durations) of a VOD media playlist."""
    init = None
    urls: list[str] = []
    durations: list[float] = []
    pending = 0.0
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-MAP:"):
            m = re.search(r'URI="([^"]+)"', line)
            init = urljoin(base, m.group(1)) if m else None
        elif line.startswith("#EXT-X-KEY:") and "METHOD=NONE" not in line:
            raise SoundCloudError("SoundCloud stream is encrypted")
        elif line.startswith("#EXTINF:"):
            try:
                pending = float(line[8:].split(",")[0])
            except ValueError:
                pending = 0.0
        elif line and not line.startswith("#"):
            urls.append(urljoin(base, line))
            durations.append(pending)
            pending = 0.0
    return init, urls, durations


async def hls_plan(track_id: str) -> HlsPlan:
    """Sign the HLS rendition, read its playlist and every segment's size (parallel HEADs)."""
    t = await raw_track(track_id)
    tc = best_transcoding(t)
    if tc is None or (tc.get("format") or {}).get("protocol") != "hls":
        raise SoundCloudError("SoundCloud HLS rendition unavailable")
    m3u8_url = await _signed_url(t, tc)
    try:
        r = await media().get(m3u8_url)
    except httpx.HTTPError as exc:
        raise SoundCloudError("SoundCloud playlist fetch failed", exc) from exc
    if r.status_code != 200:
        raise SoundCloudError(f"SoundCloud playlist answered HTTP {r.status_code}")
    init_url, urls, durations = parse_m3u8(r.text, m3u8_url)
    if not urls:
        raise SoundCloudError("SoundCloud playlist has no segments")
    sem = asyncio.Semaphore(HEAD_CONCURRENCY)

    async def body(url: str) -> bytes:
        async with sem:
            return await get_bytes(url)

    init_task = asyncio.ensure_future(body(init_url)) if init_url else None
    first_task = asyncio.ensure_future(body(urls[0]))  # its own sidx gives the index timescale
    try:
        sizes = await asyncio.gather(*(_head_size(u, sem) for u in urls[1:]))
        prefetched: dict[int, bytes] = {0: await first_task}
        sizes.insert(0, len(prefetched[0]))
        unknown = [i for i, size in enumerate(sizes) if size is None]  # no Content-Length on HEAD
        for i, data in zip(unknown, await asyncio.gather(*(body(urls[i]) for i in unknown))):
            prefetched[i] = data
        init = await init_task if init_task else b""
    finally:
        for task in (init_task, first_task):
            if task is not None and not task.done():
                task.cancel()
            if task is not None:
                task.add_done_callback(lambda f: f.cancelled() or f.exception())
    mime = str(((tc.get("format") or {}).get("mime_type")) or "")
    expiry = min((e for e in (_policy_expiry(urls[0]), _policy_expiry(m3u8_url)) if e), default=time.time() + 3600)
    return HlsPlan(
        init=init,
        urls=urls,
        durations=durations,
        sizes=[size if size is not None else len(prefetched[i]) for i, size in enumerate(sizes)],
        content_type="audio/mpeg" if mime.startswith("audio/mpeg") else "audio/mp4",
        expires_at=expiry,
        prefetched=prefetched,
    )


async def stream_kind(track_id: str) -> tuple[str, StreamInfo | None]:
    """("progressive", StreamInfo) for a direct MP3 URL, or ("hls", None) when the best rendition is HLS."""
    t = await raw_track(track_id)
    tc = best_transcoding(t)
    if tc is None:
        raise SoundCloudError("SoundCloud track is not playable (preview-only or DRM)")
    if (tc.get("format") or {}).get("protocol") == "hls":
        return "hls", None
    url = await _signed_url(t, tc)
    return "progressive", StreamInfo(
        url=url,
        expires_at=_policy_expiry(url) or time.time() + 300,
        content_type="audio/mpeg",
        headers={"User-Agent": USER_AGENT},
    )


async def resolve_progressive(track_id: str) -> StreamInfo:
    kind, info = await stream_kind(track_id)
    if info is None:
        raise SoundCloudError(f"SoundCloud track is {kind}, not progressive")
    return info
