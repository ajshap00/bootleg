"""SQLite engine, session dependency and schema bootstrap."""
from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from functools import partial
from typing import Any, TypeVar

import anyio.to_thread
from anyio import CapacityLimiter
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, create_engine

from .config import settings

_engine: Engine | None = None
DB_THREADS = 8
T = TypeVar("T")


def _make_engine(url: str) -> Engine:
    engine = create_engine(
        url,
        connect_args={"check_same_thread": False},
        # SQLite in WAL mode handles many readers; a small pool starves under artwork/stream bursts.
        pool_size=20,
        max_overflow=40,
        pool_timeout=10,
    )

    @event.listens_for(engine, "connect")
    def _pragmas(dbapi_conn, _record):  # noqa: ANN001
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA busy_timeout=5000")
        cur.close()

    return engine


def get_engine() -> Engine:
    global _engine
    if _engine is None:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        _engine = _make_engine(settings.db_url)
    return _engine


def set_engine(engine: Engine) -> None:
    """Swap the engine (tests)."""
    global _engine
    _engine = engine


def init_db() -> None:
    from . import models  # noqa: F401  (register tables)

    SQLModel.metadata.create_all(get_engine())


def get_session() -> Iterator[Session]:
    with Session(get_engine()) as session:
        yield session


_db_limiter: tuple[asyncio.AbstractEventLoop, CapacityLimiter] | None = None


async def run_db(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """Run blocking SQLite work off the event loop, on threads of its own.

    Async code must never touch the database directly: a pool checkout or a busy lock would
    freeze every request (and SIGTERM). Separate from FastAPI's default pool (sync dependencies,
    endpoints) and from YouTube library calls, so neither can starve it.
    """
    global _db_limiter
    loop = asyncio.get_running_loop()
    if _db_limiter is None or _db_limiter[0] is not loop:
        _db_limiter = (loop, CapacityLimiter(DB_THREADS))
    return await anyio.to_thread.run_sync(partial(fn, *args, **kwargs), limiter=_db_limiter[1])
