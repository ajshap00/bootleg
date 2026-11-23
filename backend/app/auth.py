"""Password hashing, cookie sessions, auth dependencies and the auth/admin routers."""
from __future__ import annotations

import hashlib
import secrets
import time
from collections import defaultdict, deque
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Cookie, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from . import schemas as s
from . import youtube_service
from .config import settings
from .db import get_engine, get_session
from .errors import ApiError
from .models import SessionRow, User

COOKIE = "bootleg_session"
MAX_AGE = 365 * 24 * 3600
_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(stored: str, password: str) -> bool:
    try:
        return _hasher.verify(stored, password)
    except (VerificationError, InvalidHashError):
        return False


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def to_user(u: User) -> s.User:
    assert u.id is not None
    return s.User(id=u.id, username=u.username, is_admin=u.is_admin)


def create_user(session: Session, username: str, password: str, admin: bool = False) -> User:
    username = username.strip()
    if not username or not password:
        raise ApiError(400, "username and password are required")
    if session.exec(select(User).where(User.username == username)).first():
        raise ApiError(409, f"user '{username}' already exists")
    first = session.exec(select(User)).first() is None
    user = User(username=username, password_hash=hash_password(password), is_admin=admin or first)
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def current_user(token: Annotated[str | None, Cookie(alias=COOKIE)] = None) -> User:
    # Short-lived session of its own: the router-level auth dependency must not pin a pooled
    # connection for the whole request (image fetches and audio streams run for seconds to minutes).
    if token:
        with Session(get_engine()) as session:
            row = session.get(SessionRow, _token_hash(token))
            user = session.get(User, row.user_id) if row else None
            if user:
                session.expunge(user)
                return user
    raise ApiError(401, "login required")


def admin_user(user: Annotated[User, Depends(current_user)]) -> User:
    if not user.is_admin:
        raise ApiError(403, "admin only")
    return user


CurrentUser = Annotated[User, Depends(current_user)]
AdminUser = Annotated[User, Depends(admin_user)]
DbSession = Annotated[Session, Depends(get_session)]


class _Throttle:
    """Cheap brute-force brake: 10 failed logins per minute per (ip, username)."""

    def __init__(self, limit: int = 10, window: float = 60.0) -> None:
        self.limit, self.window = limit, window
        self._fails: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> None:
        q = self._fails[key]
        now = time.monotonic()
        while q and q[0] < now - self.window:
            q.popleft()
        if len(q) >= self.limit:
            raise ApiError(429, "too many failed logins, try again in a minute")

    def fail(self, key: str) -> None:
        self._fails[key].append(time.monotonic())

    def reset(self, key: str) -> None:
        self._fails.pop(key, None)


throttle = _Throttle()
router = APIRouter(prefix="/api")


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


@router.get("/health")
def health() -> dict:
    return {"ok": True, "ytdlpVersion": youtube_service.ytdlp_version()}


@router.post("/auth/login", response_model=s.User, response_model_by_alias=True)
def login(body: Credentials, request: Request, response: Response, session: DbSession) -> s.User:
    key = f"{request.client.host if request.client else '?'}|{body.username.lower()}"
    throttle.check(key)
    user = session.exec(select(User).where(User.username == body.username.strip())).first()
    if not user or not verify_password(user.password_hash, body.password):
        throttle.fail(key)
        raise ApiError(401, "wrong username or password")
    throttle.reset(key)
    token = secrets.token_urlsafe(32)
    session.add(SessionRow(token_hash=_token_hash(token), user_id=user.id))  # type: ignore[arg-type]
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
