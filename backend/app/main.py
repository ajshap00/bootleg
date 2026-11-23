"""App factory: lifespan, error handlers, routers and SPA static serving."""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from . import attribution, auth, explicit_backfill, genres, overrides, spotify_history, stream
from .connect import ConnectHub, install_shutdown_hook
from .config import settings
from .db import init_db
from .errors import ApiError, code_for
from .routers import catalog, connect, history, home, imports, library, mixtape, playlists, shares, stats, track_overrides, unofficial
from .youtube_service import ExtractionError

log = logging.getLogger("bootleg")


# Audio relays byte ranges (Content-Range/Content-Length must match the raw bytes) and images
# are already compressed: these paths pass through uncompressed. The Connect event stream must
# not be buffered by the compressor (events would arrive late or never).
GZIP_EXEMPT_PREFIXES = ("/api/stream/", "/api/img", "/api/connect/events")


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
    # Imported Spotify artists not credited yet (a previous run hit its cap or YT Music errors).
    credits = asyncio.create_task(spotify_history.credit_artists(spotify_history.LOOKUP_DELAY))
    # Tracks saved before the explicit flag existed read back as not explicit; low priority.
    explicit = asyncio.create_task(explicit_backfill.backfill())
    try:
        yield
    finally:
        backfill.cancel()
        credits.cancel()
        explicit.cancel()
        spotify_history.cancel_credits()
        genres.cancel()
        await app.state.http.aclose()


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

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error", exc_info=exc)
        return _error(500, "server_error", "internal server error")


def _mount_spa(app: FastAPI, dist: Path) -> None:
    index = dist / "index.html"

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str):  # noqa: ANN202
        if path == "api" or path.startswith("api/"):
            return _error(404, "not_found", "no such endpoint")
        candidate = (dist / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(dist):
            cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
            return FileResponse(candidate, headers={"Cache-Control": cache})
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


def create_app() -> FastAPI:
    app = FastAPI(title="Bootleg", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.connect = ConnectHub()
    _register_errors(app)
    app.add_middleware(SelectiveGZip, minimum_size=1000)
    for r in (auth.router, stream.router, catalog.router, library.router, playlists.router,
              history.router, home.router, stats.router, mixtape.router, imports.router, imports.resolve_router, shares.router, unofficial.router,
              track_overrides.router,
              connect.router):
        app.include_router(r)
    if (settings.frontend_dist / "index.html").is_file():
        _mount_spa(app, settings.frontend_dist)
    return app


app = create_app()
