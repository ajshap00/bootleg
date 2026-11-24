"""Tiny in-memory caches: a TTL cache with single-flight fills, and a size-capped dict."""
from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from typing import Generic, TypeVar

K = TypeVar("K")
T = TypeVar("T")
V = TypeVar("V")


class BoundedDict(OrderedDict[K, V]):
    """A dict that keeps at most `max_items` entries, dropping the least recently written or read.

    For module-level memories (last page served, remembered answers) that must not grow with every
    id a client ever asks for. Keeps the plain dict protocol: get, [], pop, in, clear."""

    def __init__(self, max_items: int) -> None:
        super().__init__()
        self.max_items = max_items

    def __setitem__(self, key: K, value: V) -> None:
        super().__setitem__(key, value)
        self.move_to_end(key)
        while len(self) > self.max_items:
            self.popitem(last=False)

    def get(self, key: K, default: V | None = None) -> V | None:  # type: ignore[override]
        if key in self:
            self.move_to_end(key)
            return super().__getitem__(key)
        return default


class TTLCache(Generic[T]):
    def __init__(self, ttl: float, max_items: int = 512) -> None:
        self.ttl = ttl
        self.max_items = max_items
        self._items: dict[str, tuple[float, T]] = {}
        self._inflight: dict[str, asyncio.Future[T]] = {}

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

    def pop(self, key: str) -> None:
        self._items.pop(key, None)

    def clear(self) -> None:
        self._items.clear()
        self._inflight.clear()

    async def get_or_set(self, key: str, factory: Callable[[], Awaitable[T]]) -> T:
        """The cached value, else `factory()`'s. Concurrent misses of one key share one call; a
        failure is raised to every waiter and never cached."""
        cached = self.get(key)
        if cached is not None:
            return cached
        loop = asyncio.get_running_loop()
        fut = self._inflight.get(key)
        if fut is None or fut.get_loop() is not loop:  # tests run several event loops
            fut = asyncio.ensure_future(self._fill(key, factory))
            self._inflight[key] = fut

            def done(f: asyncio.Future[T], k: str = key) -> None:
                if self._inflight.get(k) is f:
                    del self._inflight[k]
                if not f.cancelled():
                    f.exception()  # retrieved: never "exception was never retrieved"

            fut.add_done_callback(done)
        return await asyncio.shield(fut)  # a cancelled waiter must not cancel the shared call

    async def _fill(self, key: str, factory: Callable[[], Awaitable[T]]) -> T:
        value = await factory()
        self.set(key, value)
        return value
