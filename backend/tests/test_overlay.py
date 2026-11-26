"""Stream overlay: token settings/regenerate, public now-playing (token only), live stream, artwork."""
import asyncio
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from app.routers import overlay as overlay_mod
from conftest import track
from test_connect import PC, Stream, _client, body


@pytest.fixture()
def app(client, make_user):
    make_user("alice")
    make_user("bob")
    return client.app


def _settings(c) -> dict:
    r = c.get("/api/overlay/settings")
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def _anon(app) -> TestClient:
    """A client with no login cookie, like an OBS browser source."""
    return TestClient(app)


def test_settings_needs_login_and_token_is_stable(login, client):
    assert client.get("/api/overlay/settings").status_code == 401
    assert client.post("/api/overlay/token").status_code == 401
    c = login("alice")
    a = _settings(c)
    assert len(a["token"]) >= 32 and a["path"] == f"/overlay?token={a['token']}"
    assert _settings(c)["token"] == a["token"]  # created once, then reused


def test_regenerate_revokes_old_token(login, client):
    c = login("alice")
    old = _settings(c)["token"]
    anon = _anon(client.app)
    assert anon.get(f"/api/overlay/now-playing?token={old}").status_code == 200
    r = c.post("/api/overlay/token")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    new = r.json()["token"]
    assert new != old and _settings(c)["token"] == new
    assert anon.get(f"/api/overlay/now-playing?token={old}").status_code == 401
    assert anon.get(f"/api/overlay/now-playing?token={new}").status_code == 200


def test_bad_tokens(app):
    anon = _anon(app)
    for q in ("", "?token=", "?token=short", "?token=" + "x" * 43, "?token=" + "!" * 40):
        r = anon.get(f"/api/overlay/now-playing{q}")
        assert r.status_code == 401, (q, r.status_code)
        assert r.json()["error"] == "invalid_token"
    assert anon.get("/api/overlay/art?token=" + "x" * 43).status_code == 401


def test_bad_token_rate_limit(app):
    anon = _anon(app)
    codes = [anon.get("/api/overlay/now-playing?token=" + "y" * 43).status_code for _ in range(35)]
    assert codes[:30] == [401] * 30 and codes[-1] == 429


def test_now_playing_without_cookie_and_no_leak(app):
    async def go():
        c, _ = await _client(app)
        token = (await c.get("/api/overlay/settings")).json()["token"]
        anon = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver")

        r = await anon.get(f"/api/overlay/now-playing?token={token}")
        assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
        assert r.json()["playing"] is False and "title" not in r.json()

        assert (await c.put("/api/connect/state", json=body(PC, 1, position=30.0))).status_code == 200
        np = (await anon.get(f"/api/overlay/now-playing?token={token}")).json()
        assert np["playing"] is True and np["title"] == "Song A" and np["artist"] == "Artist"
        assert np["durationMs"] == 200_000 and 30_000 <= np["positionMs"] < 32_000
        assert np["rate"] == 1 and np["artworkUrl"].startswith(f"/api/overlay/art?token={token}&v=")
        # Only the current track: no queue, context, devices or ids.
        assert set(np) == {"playing", "title", "artist", "album", "artworkUrl", "durationMs", "positionMs",
                           "rate", "updatedAt", "serverTime"}

        # Paused: still the track, not playing, position frozen.
        await c.put("/api/connect/state", json=body(PC, 2, queue=None, playing=False, position=40.0))
        np = (await anon.get(f"/api/overlay/now-playing?token={token}")).json()
        assert np["playing"] is False and np["positionMs"] == 40_000 and np["rate"] == 0
        await anon.aclose()
        await c.aclose()

    asyncio.run(go())


def test_token_is_per_user(app):
    async def go():
        a, _ = await _client(app, "alice")
        b, _ = await _client(app, "bob")
        a_token = (await a.get("/api/overlay/settings")).json()["token"]
        b_token = (await b.get("/api/overlay/settings")).json()["token"]
        assert a_token != b_token
        await a.put("/api/connect/state", json=body(PC, 1))
        # Bob's own cookie with Alice's token still shows Alice's player, never Bob's data;
        # Bob's token shows Bob (nothing playing).
        assert (await b.get(f"/api/overlay/now-playing?token={a_token}")).json()["title"] == "Song A"
        mine = (await b.get(f"/api/overlay/now-playing?token={b_token}")).json()
        assert set(mine) == {"playing", "serverTime"} and mine["playing"] is False
        await a.aclose()
        await b.aclose()

    asyncio.run(go())


def test_artwork_only_current_track(app, monkeypatch):
    seen: list[tuple[str, int | None]] = []

    async def fake_proxy(u, request, s=None):
        from fastapi import Response
        seen.append((u, s))
        return Response(b"\xff\xd8jpeg", media_type="image/jpeg", headers={"Cache-Control": "public, max-age=604800, immutable"})

    monkeypatch.setattr(overlay_mod.stream_mod, "image_proxy", fake_proxy)

    async def go():
        c, _ = await _client(app)
        token = (await c.get("/api/overlay/settings")).json()["token"]
        anon = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver")
        art = "/api/img?u=https%3A%2F%2Fi.ytimg.com%2Fvi%2Fabc12345678%2Fhq.jpg&s=544"
        t = track("abc12345678", title="Song A", art=art)
        await c.put("/api/connect/state", json=body(PC, 1, track=t, queue=[t]))
        url = (await anon.get(f"/api/overlay/now-playing?token={token}")).json()["artworkUrl"]
        r = await anon.get(url)
        assert r.status_code == 200 and r.content == b"\xff\xd8jpeg" and r.headers["cache-control"] == "no-store"
        assert seen == [("https://i.ytimg.com/vi/abc12345678/hq.jpg", 544)]
        # A stale or made-up key is refused: the route never fetches a caller-chosen image.
        assert (await anon.get(f"/api/overlay/art?token={token}&v=0000000000000000")).status_code == 404
        assert (await anon.get(f"/api/overlay/art?token={token}&u=https://evil.example/x.png")).status_code == 404
        # The cookie-gated image proxy itself still needs a login.
        assert (await anon.get(art)).status_code == 401
        await anon.aclose()
        await c.aclose()

    asyncio.run(go())


class OverlayStream(Stream):
    def __init__(self, app, token: str) -> None:
        super().__init__(app, "", "unused-device-1")
        self.scope["path"] = self.scope["raw_path"] = "/api/overlay/stream"
        self.scope["raw_path"] = b"/api/overlay/stream"
        self.scope["query_string"] = f"token={token}".encode()
        self.scope["headers"] = [(b"host", b"testserver"), (b"accept-encoding", b"gzip")]


def test_stream_updates_and_revokes(app):
    async def go():
        c, _ = await _client(app)
        token = (await c.get("/api/overlay/settings")).json()["token"]
        async with OverlayStream(app, token) as s:
            first = await s.next("nowPlaying")
            assert first["playing"] is False
            assert s.headers["content-type"].startswith("text/event-stream")
            assert "no-store" in s.headers["cache-control"] and "content-encoding" not in s.headers
            # Not a Connect device: never listed.
            assert (await c.get("/api/connect/state")).json()["devices"] == []

            await c.put("/api/connect/state", json=body(PC, 1))
            st = await s.next("nowPlaying")
            assert st["title"] == "Song A" and st["playing"] is True

            await c.post("/api/overlay/token")
            assert (await s.next("bye"))["reason"] == "revoked"
        assert app.state.connect.session(1).watchers == []
        await c.aclose()

    asyncio.run(go())


def test_stream_bad_token(app):
    async def go():
        async with OverlayStream(app, "z" * 43) as s:
            assert await s.next("error") == 401

    asyncio.run(go())


def test_access_log_redacts_token():
    from app.main import _RedactTokens

    rec = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1, '%s - "%s %s"', (
        "127.0.0.1", "GET", "/api/overlay/now-playing?token=SECRETSECRET&x=1"), None)
    _RedactTokens().filter(rec)
    assert "SECRET" not in rec.getMessage() and "token=***&x=1" in rec.getMessage()


def test_spa_serves_overlay_entry(tmp_path):
    from fastapi import FastAPI

    from app.main import _mount_spa

    (tmp_path / "index.html").write_text("app")
    (tmp_path / "overlay.html").write_text("overlay")
    app = FastAPI()
    _mount_spa(app, tmp_path)
    c = TestClient(app)
    assert c.get("/overlay?token=x").text == "overlay"
    assert c.get("/overlay/").text == "overlay"
    assert c.get("/settings").text == "app"
