"""Password hashing, cookie sessions, auth dependencies and the auth/admin routers."""
from __future__ import annotations

import hashlib
import logging
import secrets
import threading
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Cookie, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete
from sqlmodel import Session, select

from . import schemas as s
from . import youtube_service
from .config import settings
from .db import get_engine, get_session
from .errors import ApiError
from .models import SessionRow, User, utcnow

log = logging.getLogger("bootleg.auth")

COOKIE = "bootleg_session"
MAX_AGE = 365 * 24 * 3600  # cookie lifetime; the server-side limit below is what counts
# A session unused for SESSION_TTL ends. `sessions.created_at` is the last renewal: each request
# moves it to now at most once per SESSION_RENEW, so a session in use never expires.
SESSION_TTL = timedelta(days=180)
SESSION_RENEW = timedelta(days=1)
_hasher = PasswordHasher()
# argon2 needs ~64 MB per verify: unauthenticated logins verify a few at a time, never hundreds.
_VERIFY_SLOTS = threading.BoundedSemaphore(4)
VERIFY_WAIT = 10.0  # seconds a login waits for a slot before answering 503
_dummy_hash: str | None = None


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(stored: str, password: str) -> bool:
    try:
        return _hasher.verify(stored, password)
    except (VerificationError, InvalidHashError):
        return False


def _verify_limited(stored: str | None, password: str) -> bool:
    """`verify_password` under the verify slots. A missing user verifies a dummy hash, so its
    answer takes as long as a wrong password."""
    global _dummy_hash
    if not _VERIFY_SLOTS.acquire(timeout=VERIFY_WAIT):
        raise ApiError(503, "server busy, try again in a moment")
    try:
        if stored is None:
            if _dummy_hash is None:
                _dummy_hash = _hasher.hash(secrets.token_urlsafe(16))
            verify_password(_dummy_hash, password)
            return False
        return verify_password(stored, password)
    finally:
        _VERIFY_SLOTS.release()


def normalize_username(name: str) -> str:
    """Usernames are stored stripped (case kept); logins match them case-insensitively."""
    return name.strip()


def find_user(session: Session, name: str) -> User | None:
    """The user named `name` (stripped): an exact match first, else the one case-insensitive match."""
    name = normalize_username(name)
    user = session.exec(select(User).where(User.username == name)).first()
    if user is None:
        folded = name.casefold()
        matches = [u for u in session.exec(select(User)) if u.username.casefold() == folded]
        user = matches[0] if len(matches) == 1 else None
    return user


def _aware(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def to_user(u: User) -> s.User:
    assert u.id is not None
    return s.User(id=u.id, username=u.username, is_admin=u.is_admin)


MAX_USERNAME = 64  # login caps match these
MAX_PASSWORD = 256


def create_user(session: Session, username: str, password: str, admin: bool = False) -> User:
    username = normalize_username(username)
    if not username or not password:
        raise ApiError(400, "username and password are required")
    if len(username) > MAX_USERNAME:
        raise ApiError(400, f"username must be at most {MAX_USERNAME} characters")
    if len(password) > MAX_PASSWORD:
        raise ApiError(400, f"password must be at most {MAX_PASSWORD} characters")
    if any(u.username.casefold() == username.casefold() for u in session.exec(select(User))):
        raise ApiError(409, f"user '{username}' already exists")
    first = session.exec(select(User)).first() is None
    user = User(username=username, password_hash=hash_password(password), is_admin=admin or first)
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def set_password(session: Session, username: str, password: str) -> User:
    """Change a user's password and end all of that user's sessions."""
    if not password:
        raise ApiError(400, "password is required")
    if len(password) > MAX_PASSWORD:
        raise ApiError(400, f"password must be at most {MAX_PASSWORD} characters")
    user = find_user(session, username)
    if user is None:
        raise ApiError(404, f"no user '{username.strip()}'")
    user.password_hash = hash_password(password)
    session.add(user)
    session.execute(delete(SessionRow).where(SessionRow.user_id == user.id))  # type: ignore[arg-type]
    session.commit()
    session.refresh(user)
    return user


def current_user(token: Annotated[str | None, Cookie(alias=COOKIE)] = None) -> User:
    # Short-lived session of its own: the router-level auth dependency must not pin a pooled
    # connection for the whole request (image fetches and audio streams run for seconds to minutes).
    if token:
        with Session(get_engine()) as session:
            row = session.get(SessionRow, _token_hash(token))
            if row is not None:
                age = utcnow() - _aware(row.created_at)
                if age > SESSION_TTL:
                    _try_commit(session, lambda: session.delete(row))
                    raise ApiError(401, "login required")
                if age > SESSION_RENEW:
                    _try_commit(session, lambda: setattr(row, "created_at", utcnow()))
                user = session.get(User, row.user_id)
                if user:
                    session.expunge(user)
                    return user
    raise ApiError(401, "login required")


def _try_commit(session: Session, change) -> None:  # noqa: ANN001
    """Best-effort session bookkeeping: a busy database never fails the request."""
    try:
        change()
        session.commit()
    except Exception as exc:  # noqa: BLE001
        session.rollback()
        log.warning("session bookkeeping skipped: %s", exc)


def admin_user(user: Annotated[User, Depends(current_user)]) -> User:
    if not user.is_admin:
        raise ApiError(403, "admin only")
    return user


CurrentUser = Annotated[User, Depends(current_user)]
AdminUser = Annotated[User, Depends(admin_user)]
DbSession = Annotated[Session, Depends(get_session)]


class _Throttle:
    """Brute-force brake: at most `limit` failed logins per `window` seconds per key.

    `attempt` counts a login before its password is checked (reserved under a lock, so parallel
    requests cannot all slip past the limit); `succeed` takes the reservation back. Keys whose
    failures are all older than the window are dropped, so the map stays small."""

    def __init__(self, limit: int, window: float, max_keys: int = 10_000) -> None:
        self.limit, self.window, self.max_keys = limit, window, max_keys
        self._fails: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        self._swept = float("-inf")

    def _sweep(self, now: float) -> None:
        if now - self._swept < self.window and len(self._fails) < self.max_keys:
            return
        self._swept = now
        for key in [k for k, q in self._fails.items() if not q or q[-1] < now - self.window]:
            del self._fails[key]

    def attempt(self, key: str) -> None:
        with self._lock:
            now = time.monotonic()
            self._sweep(now)
            q = self._fails.setdefault(key, deque())
            while q and q[0] < now - self.window:
                q.popleft()
            if len(q) >= self.limit:
                raise ApiError(429, "too many failed logins, try again later")
            q.append(now)

    def succeed(self, key: str) -> None:
        with self._lock:
            q = self._fails.get(key)
            if q:
                q.pop()

    def reset(self, key: str | None = None) -> None:
        with self._lock:
            if key is None:
                self._fails.clear()
            else:
                self._fails.pop(key, None)


throttle = _Throttle(limit=10, window=60.0)  # per (ip, username)
ip_throttle = _Throttle(limit=30, window=300.0)  # per ip, any usernames
router = APIRouter(prefix="/api")


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=MAX_USERNAME)
    password: str = Field(min_length=1, max_length=MAX_PASSWORD)


@router.get("/health")
def health() -> dict:
    return {"ok": True, "ytdlpVersion": youtube_service.ytdlp_version()}


@router.post("/auth/login", response_model=s.User, response_model_by_alias=True)
def login(body: Credentials, request: Request, response: Response, session: DbSession) -> s.User:
    ip = request.client.host if request.client else "?"
    key = f"{ip}|{normalize_username(body.username).casefold()}"
    ip_throttle.attempt(ip)
    try:
        throttle.attempt(key)
    except ApiError:
        ip_throttle.succeed(ip)
        raise
    user = find_user(session, body.username)
    try:
        ok = _verify_limited(user.password_hash if user else None, body.password)
    except ApiError:  # busy: not a failed password
        throttle.succeed(key)
        ip_throttle.succeed(ip)
        raise
    if not ok or user is None:
        raise ApiError(401, "wrong username or password")
    throttle.reset(key)
    ip_throttle.succeed(ip)
    token = secrets.token_urlsafe(32)
    session.add(SessionRow(token_hash=_token_hash(token), user_id=user.id))  # type: ignore[arg-type]
    session.execute(delete(SessionRow).where(SessionRow.created_at < utcnow() - SESSION_TTL))  # type: ignore[arg-type]
    session.commit()
    response.set_cookie(
        COOKIE, token, max_age=MAX_AGE, httponly=True, samesite="lax",
        secure=settings.secure_cookie, path="/",
    )
    return to_user(user)


@router.post("/auth/logout")
def logout(
    response: Response,
    session: DbSession,
    token: Annotated[str | None, Cookie(alias=COOKIE)] = None,
) -> dict[str, bool]:
    if token:
        row = session.get(SessionRow, _token_hash(token))
        if row:
            session.delete(row)
            session.commit()
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/auth/me", response_model=s.User)
def me(user: CurrentUser) -> s.User:
    return to_user(user)


@router.get("/users", response_model=list[s.User])
def list_users(_: CurrentUser, session: DbSession) -> list[s.User]:
    return [to_user(u) for u in session.exec(select(User).order_by(User.username))]


@router.post("/admin/users", response_model=s.User)
def admin_create_user(body: Credentials, _: AdminUser, session: DbSession) -> s.User:
    return to_user(create_user(session, body.username, body.password))


@router.post("/admin/update-ytdlp")
async def admin_update_ytdlp(_: AdminUser) -> dict:
    return await youtube_service.update_ytdlp()
