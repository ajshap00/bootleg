"""SQLite `ExternalCache` rows for results fetched from outside services (MusicBrainz, attribution)."""
from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete
from sqlalchemy.dialects.sqlite import insert
from sqlmodel import Session

from .db import get_engine, run_db
from .models import ExternalCache, utcnow

# Keys rewritten in the current refresh (`refreshing`); None outside one.
_refreshed: ContextVar[set[str] | None] = ContextVar("external_cache_refreshed", default=None)


def read_cache(key: str, ttl: timedelta) -> Any | None:
    """The stored value, or None when missing or older than `ttl`."""
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        if row is None:
            return None
        fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) - fetched > ttl:
            return None
        return json.loads(row.value_json)


def read_with_age(key: str) -> tuple[Any, timedelta] | None:
    """(stored value, its age) whatever the age, or None when missing."""
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        if row is None:
            return None
        fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
        return json.loads(row.value_json), datetime.now(timezone.utc) - fetched


@contextmanager
def refreshing() -> Iterator[None]:
    """Inside (and in tasks started inside), `aread` misses every key not yet rewritten here, so a
    rebuild fetches each source once again instead of re-reading rows that are about to expire."""
    token = _refreshed.set(set())
    try:
        yield
    finally:
        _refreshed.reset(token)


async def aread(key: str, ttl: timedelta) -> Any | None:
    """`read_cache` from async code, honouring `refreshing`."""
    done = _refreshed.get()
    if done is not None and key not in done:
        return None
    return await run_db(read_cache, key, ttl)


async def aread_with_age(key: str) -> tuple[Any, timedelta] | None:
    """`read_with_age` from async code."""
    return await run_db(read_with_age, key)


async def awrite(key: str, value: Any) -> None:
    """`write_cache` from async code; inside `refreshing` the key reads normally again."""
    await run_db(write_cache, key, value)
    if (done := _refreshed.get()) is not None:
        done.add(key)


def _upsert(session: Session, rows: list[dict[str, Any]]) -> None:
    """INSERT .. ON CONFLICT DO UPDATE: concurrent writers of one key can't race into a UNIQUE error
    (session.merge reads then inserts, so two requests caching the same key at once both inserted)."""
    stmt = insert(ExternalCache).values(rows)
    session.exec(stmt.on_conflict_do_update(  # type: ignore[call-overload]
        index_elements=["key"],
        set_={"value_json": stmt.excluded.value_json, "fetched_at": stmt.excluded.fetched_at},
    ))


def write_cache(key: str, value: Any) -> None:
    write_many({key: value})


def write_many(items: dict[str, Any]) -> None:
    """Several rows in one transaction."""
    if not items:
        return
    now = utcnow()
    rows = [{"key": k, "value_json": json.dumps(v), "fetched_at": now} for k, v in items.items()]
    with Session(get_engine()) as session:
        for i in range(0, len(rows), 500):  # stay well under SQLite's bound-parameter limit
            _upsert(session, rows[i : i + 500])
        session.commit()


def delete_cache(key: str) -> None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        if row is not None:
            session.delete(row)
            session.commit()


def delete_prefix(prefix: str) -> None:
    """Drop every row whose key starts with `prefix` (e.g. all stored stream URLs)."""
    with Session(get_engine()) as session:
        session.exec(delete(ExternalCache).where(ExternalCache.key.startswith(prefix)))  # type: ignore[call-overload,attr-defined]
        session.commit()
