"""SQLite `ExternalCache` rows for results fetched from outside services (MusicBrainz, attribution)."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.dialects.sqlite import insert
from sqlmodel import Session

from .db import get_engine
from .models import ExternalCache, utcnow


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
