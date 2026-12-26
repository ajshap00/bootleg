"""App factory: lifespan, error handlers, routers and SPA static serving."""
from __future__ import annotations

import asyncio
import logging
import re
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import artist_warm, attribution, auth, explicit_backfill, genres, lyrics_sync, overrides, song_genres, spotify_enrich, spotify_history, stream, unofficial_warm, ytdlp_updater
from .connect import ConnectHub, install_shutdown_hook
from .config import settings
from .db import init_db
from .errors import ApiError, code_for
from .routers import artist_images, catalog, connect, credits, history, home, imports, library, mixtape, overlay, playlists, shares, stats, taste, track_overrides, unofficial
from .youtube_service import ExtractionError

log = logging.getLogger("bootleg")


# Audio relays byte ranges (Content-Range/Content-Length must match the raw bytes) and images
# are already compressed: these paths pass through uncompressed. The Connect event stream must
# not be buffered by the compressor (events would arrive late or never).
GZIP_EXEMPT_PREFIXES = ("/api/stream/", "/api/img", "/api/connect/events", "/api/overlay/stream")


class SelectiveGZip:
    """GZipMiddleware for every response except paths under GZIP_EXEMPT_PREFIXES."""

    def __init__(self, app: ASGIApp, minimum_size: int = 1000) -> None:
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"].startswith(GZIP_EXEMPT_PREFIXES):
            await self.app(scope, receive, send)
        else:
            await self.gzip(scope, receive, send)


MAX_BODY = 25 * 1024 * 1024
MAX_PATH = 4096  # longer request paths are refused with 414
# Track ids in these paths are stored as sent: same bound as Track.id.
ID_PATHS = ("/api/resume/", "/api/library/likes/")
MAX_PATH_ID = 200
# Routes with their own body limit. The Spotify history import takes a whole privacy export
# (its route and spotify_history cap it); Connect messages are small.
BODY_LIMITS: tuple[tuple[str, int], ...] = (
    ("/api/import/spotify-history", spotify_history.MAX_UPLOAD + 1024 * 1024),
    ("/api/connect/", 512 * 1024),
)


def body_limit(path: str) -> int:
    return next((limit for prefix, limit in BODY_LIMITS if path.startswith(prefix)), MAX_BODY)


class BodyLimit:
    """Refuses request bodies over `body_limit(path)` with 413: up front from Content-Length, and
    while the body streams in (chunked uploads declare no length). Also refuses huge paths (414)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"]
        if len(path) > MAX_PATH or any(
            path.startswith(p) and len(path) - len(p) > MAX_PATH_ID for p in ID_PATHS
        ):
            await _error(414, "uri_too_long", "request path too long")(scope, receive, send)
            return
        limit = body_limit(path)
        declared = next((v for k, v in scope["headers"] if k == b"content-length"), None)
        if declared is not None and (not declared.isdigit() or int(declared) > limit):
            await _error(413, "payload_too_large", "request body too large")(scope, receive, send)
            return
        seen = 0

        async def capped() -> Message:
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    raise ApiError(413, "request body too large")
            return message

        await self.app(scope, capped, send)


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": code, "message": message}, status_code=status)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    overrides.current()  # warm: Connect applies track overrides without the database
    install_shutdown_hook(app.state.connect)
    settings.covers_dir.mkdir(parents=True, exist_ok=True)
    app.state.http = httpx.AsyncClient(
        timeout=httpx.Timeout(30.0, read=60.0),
        limits=httpx.Limits(max_connections=100, max_keepalive_connections=20, keepalive_expiry=60.0),
        follow_redirects=False,
    )
    # Credit stored fan uploads (YouTube, SoundCloud) so old history merges in stats; low priority.
    backfill = asyncio.create_task(attribution.backfill())
    # Imported Spotify artists not credited yet: resumes the paced lookups where the last run stopped.
    spotify_history.schedule_credits(spotify_history.LOOKUP_DELAY)
    # Imported Spotify tracks without artwork / album: resumes the paced catalog lookups.
    spotify_enrich.schedule_enrich(spotify_enrich.ENRICH_DELAY)
    # Tracks saved before the explicit flag existed read back as not explicit; low priority.
    explicit = asyncio.create_task(explicit_backfill.backfill())
    reaper = asyncio.create_task(track_overrides.reap_uploads_forever())  # unsaved artwork uploads
    # The mixtapes shelf's sources for the most played / liked / saved artists; daily, low priority.
    unofficial_warmup = asyncio.create_task(unofficial_warm.run_forever(app.state.http))
    # The stored artist pages of the same artists, so they open at once; daily, paced.
    artist_warmup = asyncio.create_task(artist_warm.run_forever())
    # Lyrics lookups for "Synced" tags: searched / shown rows first, then every song users know; paced.
    lyrics_warmup = asyncio.create_task(lyrics_sync.run_forever(app.state.http))
    # Last.fm tags for song-level genres (genre mixes): top songs first, resumes; only with LASTFM_API_KEY.
    song_genres.start()
    # yt-dlp kept current: a check shortly after startup, then daily; off with BOOTLEG_YTDLP_AUTO_UPDATE=0.
    ytdlp_check = asyncio.create_task(ytdlp_updater.run_forever())
    try:
        yield
    finally:
        backfill.cancel()
        explicit.cancel()
        reaper.cancel()
        unofficial_warmup.cancel()
        artist_warmup.cancel()
        lyrics_warmup.cancel()
        spotify_history.cancel_credits()
        spotify_enrich.cancel_enrich()
        genres.cancel()
        song_genres.cancel()
        ytdlp_check.cancel()
        ytdlp_updater.cancel()
        await app.state.http.aclose()


_TOKEN_IN_QUERY = re.compile(r"(token=)[^&\s]+")


class _RedactTokens(logging.Filter):
    """Access log lines carry the request path: hide the stream overlay's secret `token=`."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and any(isinstance(a, str) and "token=" in a for a in record.args):
            record.args = tuple(_TOKEN_IN_QUERY.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        return True


def _redact_access_log() -> None:
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, _RedactTokens) for f in access.filters):
        access.addFilter(_RedactTokens())


def _register_errors(app: FastAPI) -> None:
    @app.exception_handler(ExtractionError)
    async def _extraction(_: Request, exc: ExtractionError) -> JSONResponse:
        return _error(502, "extraction_failed", exc.message)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = exc.code if isinstance(exc, ApiError) else code_for(exc.status_code)
        return _error(exc.status_code, code, str(exc.detail))

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(p) for p in first.get("loc", []) if p != "body")
        return _error(422, "validation_error", f"{where}: {first.get('msg', 'invalid request')}".strip(": "))

    @app.exception_handler(OverflowError)
    async def _overflow(_: Request, exc: OverflowError) -> JSONResponse:
        # An id beyond SQLite's 64-bit INTEGER cannot name any row.
        if "SQLite" not in str(exc):
            log.exception("unhandled error", exc_info=exc)
            return _error(500, "server_error", "internal server error")
        return _error(404, "not_found", "not found")

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error", exc_info=exc)
        return _error(500, "server_error", "internal server error")


def _mount_spa(app: FastAPI, dist: Path) -> None:
    index = dist / "index.html"
    overlay_page = dist / "overlay.html"  # the stream overlay's own small entry (no app shell)

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str):  # noqa: ANN202
        if path == "api" or path.startswith("api/"):
            return _error(404, "not_found", "no such endpoint")
        if path in ("overlay", "overlay/") and overlay_page.is_file():
            return FileResponse(overlay_page, headers={"Cache-Control": "no-cache"})
        candidate = (dist / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(dist):
            cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
            return FileResponse(candidate, headers={"Cache-Control": cache})
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


def create_app() -> FastAPI:
    app = FastAPI(title="Bootleg", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.connect = ConnectHub()
    _redact_access_log()
    _register_errors(app)
    app.add_middleware(SelectiveGZip, minimum_size=1000)
    app.add_middleware(BodyLimit)  # outermost: refuses before anything reads the body
    for r in (auth.router, stream.router, catalog.router, library.router, playlists.router,
              history.router, home.router, stats.router, mixtape.router, imports.router, imports.resolve_router, shares.router, unofficial.router,
              track_overrides.router, artist_images.router, credits.router,
              connect.router, taste.router, overlay.router):
        app.include_router(r)
    if (settings.frontend_dist / "index.html").is_file():
        _mount_spa(app, settings.frontend_dist)
    return app


app = create_app()
