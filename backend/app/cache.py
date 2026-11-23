"""Tiny in-memory TTL cache."""
from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from typing import Generic, TypeVar

T = TypeVar("T")


class TTLCache(Generic[T]):
    def __init__(self, ttl: float, max_items: int = 512) -> None:
        self.ttl = ttl
        self.max_items = max_items
        self._items: dict[str, tuple[float, T]] = {}

    def get(self, key: str) -> T | None:
        hit = self._items.get(key)
        if hit is None:
            return None
        if hit[0] < time.monotonic():
            self._items.pop(key, None)
            return None
        return hit[1]

    def set(self, key: str, value: T, ttl: float | None = None) -> None:
        """Store `value` for `ttl` seconds (default: the cache's ttl)."""
        if len(self._items) >= self.max_items:
            now = time.monotonic()
            for k in [k for k, (exp, _) in self._items.items() if exp < now]:
                del self._items[k]
            while len(self._items) >= self.max_items:
                self._items.pop(next(iter(self._items)))
        self._items[key] = (time.monotonic() + (self.ttl if ttl is None else ttl), value)

    def clear(self) -> None:
        self._items.clear()

    async def get_or_set(self, key: str, factory: Callable[[], Awaitable[T]]) -> T:
        cached = self.get(key)
        if cached is not None:
            return cached
        value = await factory()
        self.set(key, value)
        return value
