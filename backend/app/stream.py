"""Audio stream relay (Range-aware) and artwork image proxy."""
from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator
from pathlib import Path
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse, StreamingResponse

from . import youtube_service
from .auth import current_user
from .config import settings
from .youtube_service import ExtractionError, StreamInfo

log = logging.getLogger("bootleg.stream")
router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])

CHUNK = 64 * 1024
EXPIRY_MARGIN = 300  # re-resolve 5 minutes before the URL expires
IMG_HOST_SUFFIXES = ("ytimg.com", "googleusercontent.com", "ggpht.com")
_RANGE_RE = re.compile(r"^bytes=\d*-\d*(?:,\s*\d*-\d*)*$")
_COVER_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_HI_RES_THUMB = re.compile(r"(?:maxresdefault|hq720|sddefault)\.jpg")
_PASS_HEADERS = ("content-range", "content-length", "accept-ranges")


class StreamUrlCache:
    """videoId -> resolved upstream URL, valid until `expire` minus a safety margin."""

    def __init__(self) -> None:
        self._items: dict[str, StreamInfo] = {}

    def get(self, video_id: str) -> StreamInfo | None:
        info = self._items.get(video_id)
        if info is None:
            return None
        if info.expires_at - EXPIRY_MARGIN <= time.time():
            self._items.pop(video_id, None)
            return None
        return info

    def put(self, video_id: str, info: StreamInfo) -> None:
        if len(self._items) > 256:
            now = time.time()
            for k in [k for k, v in self._items.items() if v.expires_at - EXPIRY_MARGIN <= now]:
                del self._items[k]
        self._items[video_id] = info

    def drop(self, video_id: str) -> None:
        self._items.pop(video_id, None)


url_cache = StreamUrlCache()


async def get_stream_info(video_id: str, force: bool = False) -> StreamInfo:
    if not force:
        cached = url_cache.get(video_id)
        if cached:
            return cached
    info = await youtube_service.resolve_stream(video_id)
    url_cache.put(video_id, info)
    return info


def _client(request: Request) -> httpx.AsyncClient:
    return request.app.state.http


async def _open_upstream(
    client: httpx.AsyncClient, info: StreamInfo, range_header: str | None
) -> httpx.Response:
    headers = dict(info.headers)
    if range_header:
        headers["Range"] = range_header
    req = client.build_request("GET", info.url, headers=headers)
    return await client.send(req, stream=True)


# googlevideo answers 403 for a freshly resolved URL until it has propagated (observed
# ~2-4 s after yt-dlp returns it). Poll the same URL instead of re-resolving, which would
# restart the clock.
WARMUP_DELAYS: tuple[float, ...] = (0.5, 1.0, 1.0, 1.5, 2.0, 2.0)
WARMUP_WINDOW = 15.0  # only a URL younger than this can still be warming up


async def _open_with_warmup(
    client: httpx.AsyncClient, info: StreamInfo, range_header: str | None
) -> httpx.Response | None:
    """Open the upstream response; returns None on a network error. Polls while a young URL 403s."""
    delays = WARMUP_DELAYS if time.time() - info.resolved_at < WARMUP_WINDOW else ()
    upstream: httpx.Response | None = None
    for attempt in range(len(delays) + 1):
        if attempt:
            await asyncio.sleep(delays[attempt - 1])
        try:
            upstream = await _open_upstream(client, info, range_header)
        except httpx.HTTPError:
            return None
        if upstream.status_code != 403 or attempt == len(delays):
            return upstream
        await upstream.aclose()
    return upstream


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
        url_cache.drop(video_id)
        info = await get_stream_info(video_id, force=True)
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


@router.api_route("/stream/{video_id}", methods=["GET", "HEAD"])
async def stream_audio(video_id: str, request: Request) -> Response:
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,32}", video_id):
        raise HTTPException(404, "bad video id")
    range_header = request.headers.get("range")
    if range_header and not _RANGE_RE.match(range_header.strip()):
        range_header = None  # malformed Range is ignored (RFC 9110)
    # googlevideo throttles range-less fetches to a trickle; always ask for a range and
    # present the answer to a range-less client as a plain 200.
    whole_file = range_header is None
    upstream, info = await _upstream_with_retry(request, video_id, range_header or "bytes=0-")

    status = upstream.status_code
    if whole_file and status == 206:
        status = 200
    if status >= 400 and status != 416:
        await upstream.aclose()
        url_cache.drop(video_id)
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

    if request.method == "HEAD":
        await upstream.aclose()
        return Response(status_code=status, headers=headers)
    return StreamingResponse(_relay_body(upstream), status_code=status, headers=headers)


@router.post("/stream/{video_id}/prepare")
async def prepare(video_id: str) -> dict[str, bool]:
    await get_stream_info(video_id)
    return {"ok": True}


# ------------------------------------------------------------------ images

def host_allowed(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    return parsed.scheme in ("http", "https") and any(
        host == suffix or host.endswith("." + suffix) for suffix in IMG_HOST_SUFFIXES
    )


@router.get("/img")
async def image_proxy(u: str, request: Request) -> Response:
    if not host_allowed(u):
        raise HTTPException(400, "image host not allowed")
    try:
        resp = await _client(request).get(u, follow_redirects=False)
        if resp.status_code == 404 and _HI_RES_THUMB.search(u):
            # maxresdefault/hq720 do not exist for every upload; hqdefault always does.
            resp = await _client(request).get(_HI_RES_THUMB.sub("hqdefault.jpg", u.split("?")[0]))
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"image fetch failed: {exc}") from exc
    if resp.status_code != 200:
        raise HTTPException(404 if resp.status_code == 404 else 502, "image unavailable")
    ctype = resp.headers.get("content-type", "image/jpeg")
    if not ctype.startswith("image/"):
        raise HTTPException(502, "upstream did not return an image")
    return Response(
        resp.content,
        media_type=ctype,
        headers={"Cache-Control": "public, max-age=604800, immutable"},
    )


@router.get("/img/cover/{file}")
async def playlist_cover(file: str) -> Response:
    if not _COVER_RE.match(file) or file.startswith("."):
        raise HTTPException(404, "not found")
    path: Path = settings.covers_dir / file
    if not path.is_file():
        raise HTTPException(404, "not found")
    return FileResponse(path, headers={"Cache-Control": "public, max-age=604800"})
