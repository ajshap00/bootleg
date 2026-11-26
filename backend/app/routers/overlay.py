"""Stream overlay: a public, read-only "now playing" feed for OBS / Streamlabs / StreamElements.

The overlay page (`/overlay?token=…`) runs in a streaming app's browser source with no login
cookie, so its endpoints authenticate with a per-user secret token instead. The token grants
only the current track (title, artist, album, artwork, position) of its user, nothing else.

The data comes from the Connect hub: the active device already publishes every change plus a
5 s heartbeat, so the overlay needs no extra reporting from the player.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
import threading
import time
from collections import deque
from typing import Annotated, Any
from urllib.parse import parse_qs, urlsplit

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlmodel import Session, select

from .. import stream as stream_mod
from ..auth import CurrentUser
from ..connect import ConnectHub, now_ms
from ..db import get_engine
from ..errors import ApiError
from ..models import OverlayToken

router = APIRouter(prefix="/api/overlay")

NO_STORE = {"Cache-Control": "no-store"}
TOKEN_BYTES = 32  # token_urlsafe(32) gives 43 characters
TOKEN_RE = r"^[A-Za-z0-9_-]{32,128}$"
MAX_STREAMS = 4  # open overlay streams per user; the oldest is closed beyond this
STREAM_RESYNC_SECONDS = 15.0  # an unchanged state is resent this often (keeps proxies and the page alive)
COVER_PREFIX = "/api/img/cover/"
ART_MIN_PX = 256  # card art is 86 px; 256 stays sharp at 2x scale on a HiDPI stream


class _Window:
    """At most `limit` hits per `window` seconds per key (sliding). Small, in memory."""

    def __init__(self, limit: int, window: float, max_keys: int = 10_000) -> None:
        self.limit, self.window, self.max_keys = limit, window, max_keys
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str) -> bool:
        with self._lock:
            now = time.monotonic()
            if len(self._hits) >= self.max_keys:
                for k in [k for k, q in self._hits.items() if not q or q[-1] < now - self.window]:
                    del self._hits[k]
            q = self._hits.setdefault(key, deque())
            while q and q[0] < now - self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


# Polling every 2 s is 30 a minute per open overlay; a few sources plus the Settings preview fit.
token_limit = _Window(limit=300, window=60.0)
# Wrong tokens per client IP: guessing a 43-character token is hopeless, this only stops noise.
bad_token_limit = _Window(limit=30, window=300.0)

# token -> user id. Filled on first use; regenerating drops the user's old entry.
_token_cache: dict[str, int] = {}
_cache_lock = threading.Lock()


def reset_state() -> None:
    """Tests: forget cached tokens and rate-limit counters."""
    with _cache_lock:
        _token_cache.clear()
    token_limit.reset()
    bad_token_limit.reset()


def _lookup(token: str) -> int | None:
    # One lock across read and fill: a regenerate between the two cannot leave the old token cached.
    with _cache_lock:
        uid = _token_cache.get(token)
        if uid is not None:
            return uid
        with Session(get_engine()) as session:
            row = session.exec(select(OverlayToken).where(OverlayToken.token == token)).first()
        if row is None:
            return None
        _token_cache[token] = row.user_id
        return row.user_id


def _still_valid(token: str, uid: int) -> bool:
    with _cache_lock:
        return _token_cache.get(token) == uid


def overlay_user(request: Request, token: Annotated[str, Query(max_length=128)] = "") -> int:
    """Token auth for the public endpoints (sync: the lookup may touch the database)."""
    ip = request.client.host if request.client else "?"
    if not token or not re.fullmatch(TOKEN_RE, token):
        uid = None
    else:
        uid = _lookup(token)
    if uid is None:
        if not bad_token_limit.hit(ip):
            raise ApiError(429, "too many requests")
        raise ApiError(401, "invalid overlay link", "invalid_token")
    if not token_limit.hit(f"u{uid}"):
        raise ApiError(429, "too many requests")
    return uid


OverlayUser = Annotated[int, Depends(overlay_user)]


def hub(request: Request) -> ConnectHub:
    return request.app.state.connect


Hub = Annotated[ConnectHub, Depends(hub)]


def _new_token(session: Session, user_id: int) -> str:
    token = secrets.token_urlsafe(TOKEN_BYTES)
    row = session.get(OverlayToken, user_id)
    if row is None:
        session.add(OverlayToken(user_id=user_id, token=token))
    else:
        row.token = token
        session.add(row)
    session.commit()
    return token


def _settings(token: str) -> dict[str, str]:
    return {"token": token, "path": f"/overlay?token={token}"}


@router.get("/settings")
def get_settings(user: CurrentUser) -> Response:
    assert user.id is not None
    with Session(get_engine()) as session:
        row = session.get(OverlayToken, user.id)
        token = row.token if row else _new_token(session, user.id)
    return Response(json.dumps(_settings(token)), media_type="application/json", headers=NO_STORE)


@router.post("/token")
async def regenerate(user: CurrentUser, h: Hub) -> Response:
    """New token: the old one stops working at once and its open streams end."""
    uid = user.id
    assert uid is not None

    def write() -> str:
        with Session(get_engine()) as session:
            return _new_token(session, uid)

    token = await asyncio.to_thread(write)
    with _cache_lock:
        for t in [t for t, u in _token_cache.items() if u == uid]:
            del _token_cache[t]
    h.close_watchers(uid, "revoked")
    return Response(json.dumps(_settings(token)), media_type="application/json", headers=NO_STORE)


def art_key(url: str) -> str:
    return hashlib.sha256(url.encode()).hexdigest()[:16]


def now_playing(h: ConnectHub, uid: int, token: str) -> dict[str, Any]:
    """The public payload: the current track and position only."""
    h.sweep(uid)
    p, at = h.session(uid).playback, now_ms()
    t = p.track
    if not t:
        return {"playing": False, "serverTime": at}
    art = t.get("artworkUrl")
    return {
        "playing": p.playing,
        "title": t.get("title") or "",
        "artist": t.get("artist") or "",
        "album": t.get("album"),
        "artworkUrl": f"/api/overlay/art?token={token}&v={art_key(art)}" if art else None,
        "durationMs": round(float(t.get("duration") or 0) * 1000),
        "positionMs": round(p.position_now(at) * 1000),
        # 0 while the player loads or buffers: the position holds still.
        "rate": p.rate if p.playing else 0,
        "updatedAt": p.updated_at,
        "serverTime": at,
    }


@router.get("/now-playing")
async def get_now_playing(uid: OverlayUser, h: Hub, token: str = "") -> Response:
    return Response(json.dumps(now_playing(h, uid, token)), media_type="application/json", headers=NO_STORE)


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'), allow_nan=False)}\n\n"


@router.get("/stream")
async def get_stream(uid: OverlayUser, h: Hub, token: str = "") -> StreamingResponse:
    async def events():
        w = h.watch(uid, MAX_STREAMS)  # inside the generator: its `finally` always runs
        try:
            yield "retry: 3000\n\n"
            while not w.closed:
                w.wake.clear()
                if not _still_valid(token, uid):
                    w.close("revoked")
                    break
                yield _sse("nowPlaying", now_playing(h, uid, token))
                try:
                    await asyncio.wait_for(w.wake.wait(), STREAM_RESYNC_SECONDS)
                except TimeoutError:
                    pass
            if w.bye:
                yield _sse("bye", {"reason": w.bye})
        finally:
            h.unwatch(uid, w)

    headers = {"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"}
    return StreamingResponse(events(), media_type="text/event-stream", headers=headers)


@router.get("/art")
async def get_art(uid: OverlayUser, h: Hub, request: Request, v: Annotated[str, Query(max_length=32)] = "") -> Response:
    """The current track's artwork, without a login. Only that one image: no caller-chosen URL."""
    t = h.session(uid).playback.track
    url = t.get("artworkUrl") if t else None
    if not url or v != art_key(url):
        raise ApiError(404, "no artwork")
    if url.startswith(COVER_PREFIX):
        resp: Response = await stream_mod.playlist_cover(url[len(COVER_PREFIX):])
    elif url.startswith("/api/img?"):
        q = parse_qs(urlsplit(url).query)
        u = (q.get("u") or [""])[0]
        size = (q.get("s") or [""])[0]
        if not u:
            raise ApiError(404, "no artwork")
        # Stored thumbnails can be tiny (60 px): ask for at least ART_MIN_PX for a sharp card.
        resp = await stream_mod.image_proxy(u, request, max(int(size) if size.isdigit() else 0, ART_MIN_PX))
    else:
        raise ApiError(404, "no artwork")
    resp.headers["Cache-Control"] = "no-store"
    return resp
