"""The event loop never blocks: SQLite runs on worker threads, YouTube time boxes hold when
YouTube hangs, and slow YouTube calls cannot starve auth or health (add2bff froze the whole
server: an attribution cache read waited on the event loop for a pooled connection)."""
import asyncio
import threading
import time

import httpx
import pytest

from app import external_cache
from app import youtube_service as yt
from conftest import track

FAN = "Lil Wayne - Hollyweezy (Unreleased)"


def ytm_video(i: int, title: str = FAN) -> dict:
    return {"title": title, "videoId": f"fan{i:08d}", "resultType": "video", "videoType": "MUSIC_VIDEO_TYPE_UGC",
            "artists": [{"name": "Fan", "id": "UCfan"}], "duration": "3:00"}


def flat(i: int, title: str) -> dict:
    return {"id": f"ytd{i:08d}", "title": title, "channel": f"chan{i}", "duration": 180,
            "url": f"https://www.youtube.com/watch?v=ytd{i:08d}"}


@pytest.fixture()
def cache_calls(monkeypatch):
    """Record every ExternalCache database access made from an event-loop thread."""
    on_loop: list[str] = []
    real = external_cache.get_engine

    def guarded():
        try:
            asyncio.get_running_loop()
            on_loop.append(threading.current_thread().name)
        except RuntimeError:
            pass
        return real()

    monkeypatch.setattr(external_cache, "get_engine", guarded)
    return on_loop


def test_cache_never_touched_on_event_loop(login, client, monkeypatch, cache_calls):
    from app import soundcloud_service as sc
    from test_soundcloud import raw

    login()
    monkeypatch.setattr(yt, "_ytm_search_blocking", lambda q, f: [ytm_video(1)] if f == "videos" else [])
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [flat(1, "Drake - Leak #drizzy")])

    def soundcloud(request):
        return httpx.Response(200, json={"collection": [raw(1)] if request.url.path == "/search/tracks" else []})

    monkeypatch.setattr(sc, "_http", httpx.AsyncClient(transport=httpx.MockTransport(soundcloud)))
    assert client.get("/api/search", params={"q": "loop guard"}).status_code == 200
    assert client.get("/api/search/youtube", params={"q": "loop guard"}).status_code == 200
    assert client.get("/api/search/soundcloud", params={"q": "loop guard"}).json()["tracks"]
    fan = track("f1111111111", title="Hollyweezy", artist="Fan", source="youtube", originalTitle=FAN)
    assert client.post("/api/history", json={"track": fan}).status_code == 200
    assert client.put("/api/library/likes", json=fan).status_code == 200
    time.sleep(0.3)  # background artist lookups write their (miss) results
    assert cache_calls == []


async def _logged_in(app) -> httpx.AsyncClient:
    c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", timeout=30)
    r = await c.post("/api/auth/login", json={"username": "alice", "password": "pw-12345"})
    assert r.status_code == 200, r.text
    return c


async def _heartbeat(stop: asyncio.Event) -> float:
    """Largest gap between 10 ms ticks of the event loop while `stop` is unset."""
    worst, last = 0.0, time.monotonic()
    while not stop.is_set():
        await asyncio.sleep(0.01)
        now = time.monotonic()
        worst, last = max(worst, now - last), now
    return worst


def test_slow_database_does_not_stall_the_loop(client, make_user, monkeypatch):
    """Every cache read takes 0.5 s: concurrent searches overlap and the loop keeps ticking."""
    make_user("alice")
    real = external_cache.get_engine

    def slow():
        time.sleep(0.5)
        return real()

    monkeypatch.setattr(external_cache, "get_engine", slow)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [flat(0, f"{q} Artist - Song")])

    async def go():
        c = await _logged_in(client.app)
        stop = asyncio.Event()
        beat = asyncio.create_task(_heartbeat(stop))
        started = time.monotonic()
        rs = await asyncio.gather(*(c.get("/api/search/youtube", params={"q": f"slowdb{i}"}) for i in range(6)))
        elapsed = time.monotonic() - started
        stop.set()
        await c.aclose()
        return rs, elapsed, await beat

    rs, elapsed, gap = asyncio.run(go())
    assert all(r.status_code == 200 for r in rs)
    assert elapsed < 2.0  # 6 requests x 0.5 s each would be 3 s serialized
    assert gap < 0.25


class _HangingYTM:
    def search(self, *a, **k):
        time.sleep(1.5)
        return []

    def get_search_suggestions(self, *a, **k):
        time.sleep(1.5)
        return []


def test_boxes_hold_and_auth_stays_fast_when_youtube_hangs(client, make_user, monkeypatch):
    """A typing burst against a hanging YouTube: every search answers within its box, and an
    authenticated request and /api/health stay fast (the default threadpool is not starved)."""
    make_user("alice")
    for name in ("SEARCH_CALL_SECONDS", "YOUTUBE_SEARCH_SECONDS", "SUGGEST_SECONDS"):
        monkeypatch.setattr(yt, name, 0.3)
    monkeypatch.setattr(yt, "_ytmusic", lambda: _HangingYTM())
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: time.sleep(1.5) or [])

    async def timed(c: httpx.AsyncClient, path: str, **params):
        t = time.monotonic()
        r = await c.get(path, params=params)
        return path, r.status_code, time.monotonic() - t

    async def go():
        c = await _logged_in(client.app)
        burst = []
        for i in range(12):
            q = f"hang{i}"
            burst += [asyncio.create_task(timed(c, f"/api/{ep}", q=q)) for ep in ("search", "search/youtube", "search/suggest")]
            await asyncio.sleep(0.02)
        probes = await asyncio.gather(timed(c, "/api/playlists"), timed(c, "/api/health"))
        searches = await asyncio.gather(*burst)
        await c.aclose()
        return searches, probes

    searches, probes = asyncio.run(go())
    slow = [s for s in searches if s[2] > 1.0]
    assert not slow, slow
    assert all(code in (200, 502) for _, code, _ in searches)
    assert all(code == 200 and took < 0.5 for _, code, took in probes), probes
    deadline = time.monotonic() + 5  # abandoned threads finish on their own and free their slots
    while yt._search_slots._value < yt.SEARCH_THREADS and time.monotonic() < deadline:
        time.sleep(0.05)
    assert yt._search_slots._value == yt.SEARCH_THREADS
