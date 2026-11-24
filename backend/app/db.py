"""SQLite engine, session dependency and schema bootstrap."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from functools import partial
from typing import Any, TypeVar

import anyio.to_thread
from anyio import CapacityLimiter
from sqlalchemy import delete, event
from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, col, create_engine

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
    migrate(get_engine())
    prune_external_cache(get_engine())


# ExternalCache rows past their reader's TTL that nothing else ever deletes, by key prefix. Only
# prefixes whose TTL is fixed belong here (stream.py reads `stream-url:` rows for at most 1 day).
_EXPIRED_ROWS = {"stream-url:": timedelta(days=1)}
log = logging.getLogger("bootleg.db")


def prune_external_cache(engine: Engine) -> int:
    """Delete expired cache rows (startup). Idempotent; a failure is logged, never fatal."""
    from .models import ExternalCache

    removed = 0
    now = datetime.now(timezone.utc)
    try:
        with Session(engine) as session:
            for prefix, ttl in _EXPIRED_ROWS.items():
                # A key range (prefix .. prefix with its last char bumped) walks the primary key index.
                end = prefix[:-1] + chr(ord(prefix[-1]) + 1)
                result = session.exec(delete(ExternalCache).where(  # type: ignore[call-overload]
                    col(ExternalCache.key) >= prefix, col(ExternalCache.key) < end,
                    col(ExternalCache.fetched_at) < now - ttl))
                removed += result.rowcount or 0
            session.commit()
    except Exception:  # noqa: BLE001 - a busy database must not stop the server starting
        log.warning("external cache cleanup failed", exc_info=True)
        return 0
    return removed


# Columns added after the first release: create_all never alters an existing table.
_ADDED_COLUMNS = {
    "history": {"source": "VARCHAR", "seconds": "FLOAT", "context_route": "VARCHAR", "context_label": "VARCHAR",
                "stream": "BOOLEAN", "end_reason": "VARCHAR", "play_id": "VARCHAR"},
    "track_overrides": {"track_number": "INTEGER", "artwork_url": "VARCHAR", "created_at": "DATETIME"},
    "shares": {"accepted_playlist_id": "INTEGER"},
}
_INDEXES = (
    "CREATE INDEX IF NOT EXISTS ix_history_user_played ON history (user_id, played_at)",
    # Covers the stats queries (GROUP BY track_id / day over a played_at range) without table reads.
    # Replaces ix_history_stats, which predates the stream / end_reason columns.
    "DROP INDEX IF EXISTS ix_history_stats",
    "CREATE INDEX IF NOT EXISTS ix_history_stats2 ON history (user_id, played_at, track_id, seconds, stream, end_reason)",
    # Live plays update their own row by the client's play id.
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_history_play ON history (user_id, play_id) WHERE play_id IS NOT NULL",
    # Imported plays dedupe on (user, track, time); live plays are never constrained.
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_history_import ON history (user_id, track_id, played_at) "
    "WHERE source IS NOT NULL",
)


def migrate(engine: Engine) -> None:
    """Additive, idempotent schema changes for databases created by older versions."""
    with engine.begin() as conn:
        for table, columns in _ADDED_COLUMNS.items():
            have = {row[1] for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}
            if not have:  # no such table yet: create_all makes it complete
                continue
            for name, sql_type in columns.items():
                if name not in have:
                    conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {sql_type}")
        for sql in _INDEXES:
            conn.exec_driver_sql(sql)
        # Overrides from before `created_at` existed: their last edit is the best known first edit.
        if conn.exec_driver_sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='track_overrides'").first():
            conn.exec_driver_sql("UPDATE track_overrides SET created_at = updated_at WHERE created_at IS NULL")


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
