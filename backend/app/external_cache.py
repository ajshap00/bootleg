"""SQLite `ExternalCache` rows for results fetched from outside services (MusicBrainz, attribution)."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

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


def write_cache(key: str, value: Any) -> None:
    with Session(get_engine()) as session:
        session.merge(ExternalCache(key=key, value_json=json.dumps(value), fetched_at=utcnow()))
        session.commit()


def write_many(items: dict[str, Any]) -> None:
    """Several rows in one transaction."""
    with Session(get_engine()) as session:
        now = utcnow()
        for key, value in items.items():
            session.merge(ExternalCache(key=key, value_json=json.dumps(value), fetched_at=now))
        session.commit()


def delete_cache(key: str) -> None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        if row is not None:
            session.delete(row)
            session.commit()
