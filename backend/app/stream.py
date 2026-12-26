"""Audio stream relay (Range-aware) and artwork image proxy."""
from __future__ import annotations

import asyncio
import dataclasses
import logging
import re
import time
from collections import OrderedDict
from collections.abc import AsyncIterator
from datetime import timedelta
from pathlib import Path
from urllib.parse import unquote, urljoin, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse, StreamingResponse

from . import artwork, sc_stream, stand_in, youtube_service, ytdlp_updater
from . import soundcloud_service as sc
from .auth import current_user
from .db import run_db
from .cache import BoundedDict
from .config import settings
from .external_cache import delete_cache, delete_prefix, read_cache, write_cache
from .youtube_service import AgeRestrictedError, ExtractionError, SlotsFullError, StreamInfo, is_not_found

log = logging.getLogger("bootleg.stream")
router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])

CHUNK = 64 * 1024
EXPIRY_MARGIN = 300  # re-resolve 5 minutes before the URL expires
# SoundCloud progressive URLs live only about track length + 100 s; a 5-minute margin would make
# them stale at birth. A 403 still triggers a re-resolve.
SC_EXPIRY_MARGIN = 20
_YT_ID = re.compile(r"[A-Za-z0-9_-]{6,32}")
# Image hosts the proxy fetches (full-match patterns): the CDNs the app's catalogs return. Never a
# whole provider domain: *.googleusercontent.com also covers any Google Cloud VM (bc.googleusercontent.com).
# Domains a vendor owns outright (no customer content) may match any subdomain.
_SUB = r"(?:[a-z0-9-]+\.)+"
IMG_HOSTS = (
    _SUB + r"ytimg\.com", _SUB + r"ggpht\.com",  # YouTube thumbnails, channel and artist images
    r"(?:lh|yt)\d+\.googleusercontent\.com",  # YT Music album art, YouTube artist images
    _SUB + r"sndcdn\.com",  # SoundCloud artwork and avatars
    r"(?:images|assets|filepicker-images|t2)\.genius\.com",
    _SUB + r"scdn\.co", _SUB + r"spotifycdn\.com",  # Spotify
    _SUB + r"mzstatic\.com",  # Apple
    r"coverartarchive\.org",
)
# Hosts the proxy fetches only under one path prefix: a host serving much more than images we show.
IMG_HOST_PATHS = {
    "www.gstatic.com": "/youtube/",  # YT Music's default artist avatar (artist_avatar@1200.png)
}
# Cover Art Archive redirects into archive.org storage; reachable only as a redirect hop, never as `u`.
IMG_REDIRECT_HOSTS = (r"(?:[a-z0-9-]+\.)*archive\.org",)
IMG_TYPES = ("image/jpeg", "image/png", "image/webp", "image/gif")
IMG_MAX_REDIRECTS = 3
IMG_MAX_BYTES = 15 * 1024 * 1024
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_CONTENT_RANGE_TOTAL = re.compile(r"/(\d+)$|^bytes \*/(\d+)$")
_COVER_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_HI_RES_THUMB = re.compile(r"(?:maxresdefault|hq720|sddefault)\.jpg")
_CONTENT_RANGE_SPAN = re.compile(r"^bytes (\d+)-(\d+)/")
_PASS_HEADERS = ("content-range", "content-length", "accept-ranges")
# googlevideo throttles open-ended and very long ranges to ~30 KB/s; bounded ranges of a few
# MB arrive at full speed. Long client ranges are fetched upstream in pieces of this size.
UPSTREAM_SPAN = 4 * 1024 * 1024
# The next piece is requested once the current one has at most this many bytes left, so a slow
# listener holds one upstream connection, not two, for most of each piece.
NEXT_SPAN_LEAD = 512 * 1024
_STREAM_KEY = "stream-url:"
# Row age limit; the real bound is the URL's own `expire` (googlevideo URLs live ~6 h).
_STREAM_ROW_TTL = timedelta(days=1)
# /prepare also fetches the first HEAD_BYTES of a YouTube stream, so Safari's bytes=0-1 probe
# and the start of playback are answered from memory. At most HEAD_CACHE_SIZE files (~7.5 MB).
HEAD_BYTES = 256 * 1024
HEAD_CACHE_SIZE = 30
HEAD_WAIT = 2.0  # a request waits this long for a head fetch already in flight


class StreamUrlCache:
    """videoId -> resolved upstream URL, valid until `expire` minus a safety margin.

    In memory first; with `persistent`, also in `ExternalCache` so resolves survive restarts
    (YouTube only: SoundCloud URLs expire within minutes).
    """

    def __init__(self, persistent: bool = False) -> None:
        self._items: dict[str, StreamInfo] = {}
        self.persistent = persistent

    @staticmethod
    def _fresh(info: StreamInfo, video_id: str = "") -> bool:
        margin = SC_EXPIRY_MARGIN if video_id.startswith("sc:") else EXPIRY_MARGIN
        return info.expires_at - margin > time.time()

    def _persist(self, video_id: str) -> bool:
        return self.persistent and not video_id.startswith("sc:")

    async def get(self, video_id: str) -> StreamInfo | None:
        """Memory first, then the SQLite row (read on a DB thread; `_items` stays loop-only)."""
        info = self._items.get(video_id)
        if info is None and self._persist(video_id):
            stored = await run_db(read_cache, _STREAM_KEY + video_id, _STREAM_ROW_TTL)
            info = StreamInfo(**stored) if stored else None
            if info is not None and self._fresh(info):
                self._items[video_id] = info
        if info is None:
            return None
        if not self._fresh(info, video_id):
            await self.drop(video_id)
            return None
        return info

    async def put(self, video_id: str, info: StreamInfo) -> None:
        if len(self._items) > 256:
            for k in [k for k, v in self._items.items() if not self._fresh(v, k)]:
                del self._items[k]
        self._items[video_id] = info
        if self._persist(video_id):
            await run_db(write_cache, _STREAM_KEY + video_id, dataclasses.asdict(info))

    async def drop(self, video_id: str) -> None:
        self._items.pop(video_id, None)
        if self._persist(video_id):
            await run_db(delete_cache, _STREAM_KEY + video_id)


url_cache = StreamUrlCache(persistent=True)


async def forget_resolved() -> None:
    """After yt-dlp changed: drop every resolved YouTube URL (memory and stored rows) and the
    cached heads made from them, so the next play resolves with the new code."""
    url_cache._items.clear()
    _heads.clear()
    await run_db(delete_prefix, _STREAM_KEY)


_inflight: dict[str, asyncio.Future[StreamInfo]] = {}
# Total audio size per upstream URL, learned from Content-Range (StreamInfo is not ours to extend).
# Keyed by URL, not video: a re-resolve may pick another format with another size.
_totals: BoundedDict[str, int] = BoundedDict(512)


@dataclasses.dataclass(frozen=True)
class _Head:
    url: str  # the upstream URL the bytes came from: a re-resolve may pick another file
    total: int
    data: bytes  # bytes 0..len(data)-1 of the file


_heads: OrderedDict[str, _Head] = OrderedDict()
_head_tasks: dict[str, asyncio.Task[None]] = {}


def _forget(video_id: str) -> None:
    _heads.pop(video_id, None)


def _reap(fut: asyncio.Future[StreamInfo]) -> None:
    if not fut.cancelled():
        fut.exception()  # mark retrieved: no "exception was never retrieved" warning


_loudness_tasks: dict[str, asyncio.Task[None]] = {}


async def _patch_loudness(video_id: str, url: str) -> None:
    """Fill in the loudness a yt-dlp resolve lacks, so the next /prepare levels the track."""
    try:
        loudness = await youtube_service.fetch_loudness(video_id)
        if loudness is None:
            return
        current = await url_cache.get(video_id)
        if current is not None and current.url == url and current.loudness_db is None:
            await url_cache.put(video_id, dataclasses.replace(current, loudness_db=loudness))
    finally:
        _loudness_tasks.pop(video_id, None)


async def _resolve_and_cache(video_id: str) -> StreamInfo:
    if video_id.startswith("sc:"):
        info = await sc_stream.progressive_info(video_id)
    else:
        try:
            info = await youtube_service.resolve_stream(video_id)
        except ExtractionError as exc:
            # A failed resolve is the usual sign of a stale yt-dlp; a missing, age-restricted
            # video or full slots is not.
            if not isinstance(exc, (AgeRestrictedError, SlotsFullError)) and not is_not_found(exc):
                ytdlp_updater.request_update(f"resolve of {video_id} failed")
            raise
    await url_cache.put(video_id, info)
    if info.loudness_db is None and not video_id.startswith("sc:") and video_id not in _loudness_tasks:
        # In the background: never delays this stream.
        _loudness_tasks[video_id] = asyncio.create_task(_patch_loudness(video_id, info.url))
    return info


async def get_stream_info(video_id: str, force: bool = False) -> StreamInfo:
    """Resolve (or fetch cached) stream info; concurrent resolves of one id share one future."""
    if not force:
        cached = await url_cache.get(video_id)
        if cached:
            return cached
    fut = _inflight.get(video_id)
    if fut is None:
        fut = asyncio.ensure_future(_resolve_and_cache(video_id))
        _inflight[video_id] = fut
        fut.add_done_callback(_reap)
        fut.add_done_callback(lambda f, v=video_id: _inflight.pop(v, None) if _inflight.get(v) is f else None)
    return await asyncio.shield(fut)  # a cancelled waiter must not cancel the shared resolve


async def _check_playable(video_id: str) -> None:
    """Raise ExtractionError unless `video_id` can be served (SoundCloud: HLS or progressive)."""
    if video_id.startswith("sc:"):
        await sc_stream.is_hls(video_id)
    else:
        await get_stream_info(video_id)


async def _playable_id(video_id: str) -> str:
    """The id whose audio is served for `video_id`: itself, or the stand-in of an age-restricted video.

    Everything after this (URL cache, head cache, loudness, Range relay, SoundCloud HLS) keys on
    the returned id, so a stand-in is served exactly like a track played directly.
    """
    if video_id.startswith("sc:"):
        return video_id
    known, sub = stand_in.remembered(video_id)
    if known and sub is None:
        raise AgeRestrictedError("no stand-in upload found")
    if sub is not None:
        try:
            await _check_playable(sub)
            return sub
        except ExtractionError:
            log.info("stand-in %s for %s stopped resolving; searching again", sub, video_id)
            await stand_in.drop(video_id)
    try:
        await get_stream_info(video_id)
        return video_id
    except AgeRestrictedError as exc:
        sub = await stand_in.find(video_id, exc, _check_playable)
        if sub is None:
            raise
        return sub


def _range_total(upstream: httpx.Response) -> int | None:
    value = upstream.headers.get("content-range")
    m = _CONTENT_RANGE_TOTAL.search(value) if value else None
    return int(m.group(1) or m.group(2)) if m else None


def _learn_total(info: StreamInfo, upstream: httpx.Response) -> int | None:
    total = _range_total(upstream)
    if total is not None:
        _totals[info.url] = total
    return _totals.get(info.url)


def _client(request: Request) -> httpx.AsyncClient:
    return request.app.state.http


async def _open_upstream(
    client: httpx.AsyncClient, info: StreamInfo, range_header: str | None
) -> httpx.Response:
    headers = dict(info.headers)
    if range_header:
        headers["Range"] = range_header
    req = client.build_request("GET", info.url, headers=headers)
    # googlevideo sometimes 302s to another edge host; relaying the redirect would leak
    # an IP-bound URL to the browser (and it carries no usable Location for us anyway).
    return await client.send(req, stream=True, follow_redirects=True)


# A URL from yt-dlp's fallback clients answers 403 until its pre-playback ad wait is over
# (`StreamInfo.available_at`; the first 206 often comes a little earlier). Poll the same URL
# until then instead of re-resolving, which would restart the clock. A URL without a wait
# (the fast visionos path) gets no polling: a 403 there means stale, so re-resolve.
WARMUP_POLL = 0.5
WARMUP_GRACE = 3.0  # keep polling this long past available_at
WARMUP_MAX = 20.0  # never poll longer than this after the resolve (engine STALL_MS is 30 s)


async def _open_with_warmup(
    client: httpx.AsyncClient, info: StreamInfo, range_header: str | None
) -> httpx.Response | None:
    """Open the upstream response; returns None on a network error. Polls while a waiting URL 403s."""
    deadline = min(info.available_at + WARMUP_GRACE, info.resolved_at + WARMUP_MAX) if info.available_at else 0.0
    while True:
        try:
            upstream = await _open_upstream(client, info, range_header)
        except httpx.HTTPError:
            return None
        if upstream.status_code != 403 or time.time() >= deadline:
            return upstream
        await upstream.aclose()
        await asyncio.sleep(WARMUP_POLL)


async def _upstream_with_retry(
    request: Request, video_id: str, range_header: str | None
) -> tuple[httpx.Response, StreamInfo]:
    """Open the upstream response; on 403/410 (stale URL) re-resolve once and retry."""
    client = _client(request)
    info = await get_stream_info(video_id)
    upstream = await _open_with_warmup(client, info, range_header)
    if upstream is None or upstream.status_code in (403, 410):
        if upstream is not None:
            await upstream.aclose()
        newer = await url_cache.get(video_id)
        if newer is None or newer is info:  # else a concurrent request already re-resolved
            await url_cache.drop(video_id)
            _forget(video_id)
            newer = await get_stream_info(video_id, force=True)
        info = newer
        upstream = await _open_with_warmup(client, info, range_header)
        if upstream is None:
            raise ExtractionError("Upstream audio fetch failed")
    return upstream, info


async def _relay_body(upstream: httpx.Response) -> AsyncIterator[bytes]:
    try:
        async for chunk in upstream.aiter_raw(CHUNK):
            yield chunk
    finally:
        await upstream.aclose()  # also runs when the client disconnects


def _span(upstream: httpx.Response) -> tuple[int, int] | None:
    """(first, last) byte position of a 206 answer, from its Content-Range."""
    m = _CONTENT_RANGE_SPAN.match(upstream.headers.get("content-range", ""))
    return (int(m.group(1)), int(m.group(2))) if m else None


async def _open_span(request: Request, video_id: str, first: int, last: int, total: int) -> httpx.Response:
    """Bytes first..last of the file whose size is `total`. A re-resolve mid-stream may land on
    another format: its bytes would not continue the body already sent, so that aborts."""
    upstream, _ = await _upstream_with_retry(request, video_id, f"bytes={first}-{last}")
    if upstream.status_code != 206 or (_span(upstream) or (-1,))[0] != first:
        await upstream.aclose()
        raise ExtractionError(f"Upstream audio returned HTTP {upstream.status_code} mid-stream")
    if _range_total(upstream) != total:
        await upstream.aclose()
        raise ExtractionError("Upstream audio changed format mid-stream")
    return upstream


async def _discard(task: asyncio.Task[httpx.Response]) -> None:
    if not task.done():
        task.cancel()
    try:
        upstream = await task
    except (asyncio.CancelledError, Exception):
        return
    await upstream.aclose()


async def _relay_spans(
    request: Request, video_id: str, upstream: httpx.Response, pos: int, last: int, total: int
) -> AsyncIterator[bytes]:
    """Relay `upstream`, then bytes pos..last in UPSTREAM_SPAN pieces as one continuous body.

    The next piece is requested when the current one is nearly drained (NEXT_SPAN_LEAD), so
    there is no gap between them and a slow listener holds a second connection only briefly.
    """
    nxt: asyncio.Task[httpx.Response] | None = None

    def open_next() -> asyncio.Task[httpx.Response]:
        nonlocal pos
        end = min(pos + UPSTREAM_SPAN - 1, last)
        task = asyncio.ensure_future(_open_span(request, video_id, pos, end, total))
        pos = end + 1
        return task

    try:
        while True:
            span = _span(upstream)
            left = span[1] - span[0] + 1 if span else 0
            async for chunk in upstream.aiter_raw(CHUNK):
                left -= len(chunk)
                if nxt is None and pos <= last and left <= NEXT_SPAN_LEAD:
                    nxt = open_next()
                yield chunk
            await upstream.aclose()
            if nxt is None and pos <= last:  # the piece ended short of its lead
                nxt = open_next()
            if nxt is None:
                return
            upstream, nxt = await nxt, None
    finally:
        await upstream.aclose()  # also runs when the client disconnects
        if nxt is not None:
            await _discard(nxt)


def _range_not_satisfiable(total: int | None) -> Response:
    headers = {"Content-Range": f"bytes */{total}"} if total is not None else {}
    return Response(status_code=416, headers=headers)


async def _probe_total(request: Request, video_id: str) -> int | None:
    """Learn the total size with a bytes=0-0 upstream request."""
    known = _totals.get((await get_stream_info(video_id)).url)
    if known is not None:
        return known
    upstream, info = await _upstream_with_retry(request, video_id, "bytes=0-0")
    try:
        total = _learn_total(info, upstream)
        if total is None and upstream.status_code == 200:
            length = upstream.headers.get("content-length")
            total = int(length) if length and length.isdigit() else None
            if total is not None:
                _totals[info.url] = total
        return total
    finally:
        await upstream.aclose()


async def _resolve_range(request: Request, video_id: str, header: str | None) -> str | Response | None:
    """Turn the client's Range into the upstream Range, None (no range) or a 416 response."""
    m = _RANGE_RE.match(header.strip()) if header else None
    if m is None:
        return None  # absent, multi-range or malformed: serve the whole file (RFC 9110)
    first, last = m.groups()
    if not first and not last:
        return None  # "bytes=-" is malformed (RFC 9110): ignore Range
    if first:
        if last and int(first) > int(last):
            return _range_not_satisfiable(await _probe_total(request, video_id))
        return f"bytes={first}-{last}"
    suffix = int(last)
    total = await _probe_total(request, video_id)
    if total is None:
        return None  # size unknowable: fall back to the whole file
    if suffix == 0 or total == 0:
        return _range_not_satisfiable(total)
    return f"bytes={max(total - suffix, 0)}-{total - 1}"


async def _audio_id(video_id: str) -> str:
    """Resolve-on-play ids (`spotify:`, `itunes:`) stand for their playable match, so a download or
    a client that skipped the resolve still gets audio (cached under the catalog id)."""
    if video_id.startswith(("spotify:", "itunes:")):
        from .routers.imports import resolve_track  # imports pulls in routers; resolve lazily

        video_id = (await resolve_track(video_id)).video_id
    _check_id(video_id)
    return video_id


@router.api_route("/stream/{video_id}", methods=["GET", "HEAD"])
async def stream_audio(video_id: str, request: Request) -> Response:
    video_id = await _audio_id(video_id)
    video_id = await _playable_id(video_id)
    # SoundCloud: HLS renditions are assembled into a cached file (sc_stream); progressive MP3
    # falls through to the same relay as YouTube audio.
    if video_id.startswith("sc:") and await sc_stream.is_hls(video_id):
        return await sc_stream.serve(request, video_id)
    resolved = await _resolve_range(request, video_id, request.headers.get("range"))
    if isinstance(resolved, Response):
        return resolved
    # googlevideo throttles range-less and long-range fetches to a trickle; always ask for a
    # bounded range, present the answer to a range-less client as a plain 200, and fetch the
    # rest of a long span in further bounded pieces (`_relay_spans`).
    whole_file = resolved is None
    first_s, _, last_s = (resolved or "bytes=0-").removeprefix("bytes=").partition("-")
    first, want_last = int(first_s), int(last_s) if last_s else None
    cached = await _cached_head(video_id) if first < HEAD_BYTES else None
    if cached is not None and first < len(cached[0].data):
        return _serve_head(request, video_id, *cached, first, want_last, whole_file)
    span_last = first + UPSTREAM_SPAN - 1
    if want_last is not None:
        span_last = min(span_last, want_last)
    upstream, info = await _upstream_with_retry(request, video_id, f"bytes={first}-{span_last}")

    status = upstream.status_code
    total = _learn_total(info, upstream)
    if whole_file and status == 206:
        status = 200
    if status >= 400 and status != 416:
        await upstream.aclose()
        await url_cache.drop(video_id)
        _heads.pop(video_id, None)
        if status == 403 and not video_id.startswith("sc:"):  # 403 even after a fresh resolve
            ytdlp_updater.request_update(f"upstream 403 for {video_id}")
        raise ExtractionError(f"Upstream audio returned HTTP {status}")

    headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": info.content_type,
        "Cache-Control": "private, max-age=3600",
    }
    for name in _PASS_HEADERS:
        value = upstream.headers.get(name)
        if value is not None and not (whole_file and name == "content-range"):
            headers[name.title()] = value
    if status == 416 and "Content-Range" not in headers and info.url in _totals:
        headers["Content-Range"] = f"bytes */{_totals[info.url]}"

    got = _span(upstream) if upstream.status_code == 206 else None
    if got is not None and total is not None:
        last = total - 1 if want_last is None else min(want_last, total - 1)
        headers["Content-Length"] = str(last - first + 1)
        if not whole_file:
            headers["Content-Range"] = f"bytes {first}-{last}/{total}"
        if got[1] < last:
            if request.method == "HEAD":
                await upstream.aclose()
                return Response(status_code=status, headers=headers)
            body = _relay_spans(request, video_id, upstream, got[1] + 1, last, total)
            return StreamingResponse(body, status_code=status, headers=headers)

    if request.method == "HEAD":
        await upstream.aclose()
        return Response(status_code=status, headers=headers)
    return StreamingResponse(_relay_body(upstream), status_code=status, headers=headers)


def _check_id(video_id: str) -> None:
    if not (_YT_ID.fullmatch(video_id) or sc.ID_RE.fullmatch(video_id)):
        raise HTTPException(404, "bad video id")


@router.post("/stream/{video_id}/prepare")
async def prepare(video_id: str, request: Request) -> dict[str, bool | float | None]:
    """Resolve ahead of playback. `loudnessDb` feeds the player's volume leveling (null = unknown)."""
    video_id = await _audio_id(video_id)
    video_id = await _playable_id(video_id)
    if video_id.startswith("sc:") and await sc_stream.is_hls(video_id):
        await sc_stream.prepare(video_id)
        return {"ok": True, "loudnessDb": None}
    info = await get_stream_info(video_id)
    if not video_id.startswith("sc:"):
        _start_head_fetch(_client(request), video_id, info)  # in the background: never delays this answer
    return {"ok": True, "loudnessDb": info.loudness_db}


# ------------------------------------------------------------------ stream head cache

async def _fetch_head(client: httpx.AsyncClient, video_id: str, info: StreamInfo) -> None:
    try:
        upstream = await _open_upstream(client, info, f"bytes=0-{HEAD_BYTES - 1}")
    except httpx.HTTPError:
        return
    try:
        span = _span(upstream)
        total = _learn_total(info, upstream)
        if upstream.status_code != 206 or span is None or span[0] != 0 or total is None:
            return
        data = b"".join([chunk async for chunk in upstream.aiter_raw(CHUNK)])
    except httpx.HTTPError:
        return
    finally:
        await upstream.aclose()
    if len(data) != span[1] + 1:
        return
    _heads[video_id] = _Head(info.url, total, data)
    _heads.move_to_end(video_id)
    while len(_heads) > HEAD_CACHE_SIZE:
        _heads.popitem(last=False)


def _start_head_fetch(client: httpx.AsyncClient, video_id: str, info: StreamInfo) -> None:
    head = _heads.get(video_id)
    if video_id in _head_tasks or (head is not None and head.url == info.url):
        return
    if info.available_at:  # a URL with an ad wait answers 403 for a while: leave it to the relay
        return
    task = asyncio.ensure_future(_fetch_head(client, video_id, info))
    _head_tasks[video_id] = task  # also the strong reference that keeps the task alive
    task.add_done_callback(lambda t, v=video_id: (_head_tasks.pop(v, None), t.cancelled() or t.exception()))


async def _cached_head(video_id: str) -> tuple[_Head, StreamInfo] | None:
    """The cached head of the current upstream URL, waiting briefly for a fetch in flight."""
    task = _head_tasks.get(video_id)
    if task is not None:
        await asyncio.wait({task}, timeout=HEAD_WAIT)  # never raises; a slow fetch keeps running
    head = _heads.get(video_id)
    if head is None:
        return None
    current = await url_cache.get(video_id)
    if current is None or current.url != head.url:
        _heads.pop(video_id, None)
        return None
    _heads.move_to_end(video_id)
    return head, current


def _serve_head(
    request: Request, video_id: str, head: _Head, info: StreamInfo, first: int, want_last: int | None, whole_file: bool
) -> Response:
    """Answer from the cached head; bytes past it come from upstream in UPSTREAM_SPAN pieces."""
    last = head.total - 1 if want_last is None else min(want_last, head.total - 1)
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": info.content_type,
        "Cache-Control": "private, max-age=3600",
        "Content-Length": str(last - first + 1),
    }
    if not whole_file:
        headers["Content-Range"] = f"bytes {first}-{last}/{head.total}"
    status = 200 if whole_file else 206
    if request.method == "HEAD":
        return Response(status_code=status, headers=headers)
    chunk = head.data[first : last + 1]
    body = _head_then_rest(request, video_id, chunk, first + len(chunk), last, head.total)
    return StreamingResponse(body, status_code=status, headers=headers)


async def _head_then_rest(
    request: Request, video_id: str, chunk: bytes, pos: int, last: int, total: int
) -> AsyncIterator[bytes]:
    if pos > last:
        yield chunk
        return
    end = min(pos + UPSTREAM_SPAN - 1, last)
    nxt = asyncio.ensure_future(_open_span(request, video_id, pos, end, total))
    try:
        yield chunk
    except BaseException:  # the client went away: drop the piece being fetched
        await _discard(nxt)
        raise
    upstream = await nxt
    async for piece in _relay_spans(request, video_id, upstream, end + 1, last, total):
        yield piece


# ------------------------------------------------------------------ images

def host_allowed(url: str, hosts: tuple[str, ...] = IMG_HOSTS) -> bool:
    """An http(s) URL on the default port whose host fully matches one of `hosts`, or whose host and
    path are allowed by IMG_HOST_PATHS."""
    try:
        parsed = urlparse(url)
        port = parsed.port
    except ValueError:
        return False
    host = (parsed.hostname or "").lower()
    default = {"https": 443, "http": 80}.get(parsed.scheme)
    if default is None or port not in (None, default):
        return False
    if any(re.fullmatch(h, host) for h in hosts):
        return True
    prefix = IMG_HOST_PATHS.get(host)
    # No dot segments: a client may resolve "/youtube/../x" to "/x".
    return prefix is not None and parsed.path.startswith(prefix) and not any(
        seg in (".", "..") for seg in unquote(parsed.path).split("/"))


class _ImageTooLarge(Exception):
    pass


async def _get_image(request: Request, url: str) -> tuple[httpx.Response, bytes]:
    """One GET; the body is read (at most IMG_MAX_BYTES) only for a 200."""
    async with _client(request).stream("GET", url, follow_redirects=False) as resp:
        if resp.status_code != 200:
            return resp, b""
        declared = resp.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > IMG_MAX_BYTES:
            raise _ImageTooLarge
        body = bytearray()
        async for piece in resp.aiter_bytes():
            body += piece
            if len(body) > IMG_MAX_BYTES:
                raise _ImageTooLarge
        return resp, bytes(body)


async def _fetch_image(request: Request, url: str) -> tuple[httpx.Response, bytes]:
    """GET following up to IMG_MAX_REDIRECTS redirects, re-checking the host allowlist per hop."""
    resp, body = await _get_image(request, url)
    for _ in range(IMG_MAX_REDIRECTS):
        location = resp.headers.get("location")
        if resp.status_code not in (301, 302, 303, 307, 308) or not location:
            break
        try:
            url = urljoin(url, location)
        except ValueError:
            raise HTTPException(502, "image unavailable") from None
        if not host_allowed(url, IMG_HOSTS + IMG_REDIRECT_HOSTS):
            raise HTTPException(400, "image redirect host not allowed")
        resp, body = await _get_image(request, url)
    return resp, body


@router.get("/img")
async def image_proxy(u: str, request: Request, s: int | None = None) -> Response:
    if len(u) > 4000 or not host_allowed(u):
        raise HTTPException(400, "image host not allowed")
    try:
        # `s` rewrites within the same host family, so the allowlist verdict on `u` still holds.
        tries = [x for x in artwork.candidates(u, s) if host_allowed(x)]
        for url in tries:
            resp, body = await _fetch_image(request, url)
            if resp.status_code != 404:
                break
        if resp.status_code == 404 and _HI_RES_THUMB.search(u):
            # maxresdefault/hq720 do not exist for every upload; hqdefault always does.
            resp, body = await _fetch_image(request, _HI_RES_THUMB.sub("hqdefault.jpg", u.split("?")[0]))
    except _ImageTooLarge:
        raise HTTPException(502, "image too large") from None
    except (httpx.HTTPError, ValueError) as exc:
        log.info("image fetch failed for %s: %s", u[:200], exc)
        raise HTTPException(502, "image fetch failed") from None
    if resp.status_code != 200:
        raise HTTPException(404 if resp.status_code == 404 else 502, "image unavailable")
    ctype = resp.headers.get("content-type", "image/jpeg")
    # Raster types only: an SVG served from our origin could run script.
    if ctype.split(";")[0].strip().lower() not in IMG_TYPES:
        raise HTTPException(502, "upstream did not return a raster image")
    return Response(
        body,
        media_type=ctype,
        headers={
            "Cache-Control": "public, max-age=604800, immutable",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


@router.get("/img/cover/{file}")
async def playlist_cover(file: str) -> Response:
    if not _COVER_RE.match(file) or file.startswith("."):
        raise HTTPException(404, "not found")
    path: Path = settings.covers_dir / file
    if not path.is_file():
        raise HTTPException(404, "not found")
    # Each upload gets a new random file name, so a name never changes content.
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable"})
