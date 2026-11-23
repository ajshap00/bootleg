import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="bootleg-test-")
os.environ["BOOTLEG_DATA_DIR"] = _TMP
os.environ["BOOTLEG_FRONTEND_DIST"] = os.path.join(_TMP, "no-dist")
os.environ["BOOTLEG_NO_ENV_FILE"] = "1"  # never read the owner's backend/.env in tests

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session, SQLModel, create_engine  # noqa: E402

from app import db  # noqa: E402
from app.auth import create_user  # noqa: E402


@pytest.fixture(autouse=True)
def _no_artist_lookups(monkeypatch):
    """Attribution never reaches YT Music in tests; tests that need lookups patch this again."""
    from app import attribution

    async def none(_name):
        return []

    monkeypatch.setattr(attribution, "_search_artists", none)


@pytest.fixture(autouse=True)
def _no_soundcloud(monkeypatch):
    """SoundCloud is never reached in tests: every request answers 503 unless a test patches it."""
    import httpx

    from app import soundcloud_service

    def refuse(_request):
        return httpx.Response(503)

    monkeypatch.setattr(soundcloud_service, "_http", httpx.AsyncClient(transport=httpx.MockTransport(refuse)))
    monkeypatch.setattr(soundcloud_service, "_media", httpx.AsyncClient(transport=httpx.MockTransport(refuse)))
    monkeypatch.setattr(soundcloud_service, "_last_refresh", float("-inf"))
    monkeypatch.setattr(soundcloud_service, "_client_id", "t" * 32)
    soundcloud_service._track_cache.clear()


@pytest.fixture()
def client(tmp_path):
    engine = db._make_engine(f"sqlite:///{tmp_path / 'test.db'}")
    db.set_engine(engine)
    from app.main import create_app

    app = create_app()
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def make_user(client):
    def _make(name: str, password: str = "pw-12345", admin: bool = False):
        with Session(db.get_engine()) as session:
            create_user(session, name, password, admin=admin)
        return name, password

    return _make


@pytest.fixture()
def login(client, make_user):
    """Create a user and return a client logged in as them."""

    def _login(name: str = "alice", password: str = "pw-12345"):
        make_user(name, password)
        r = client.post("/api/auth/login", json={"username": name, "password": password})
        assert r.status_code == 200, r.text
        return client

    return _login


def track(video_id: str = "abc12345678", title: str = "Song", artist: str = "Artist", art: str | None = None, **extra):
    base = {
        "id": video_id, "videoId": video_id, "source": "ytmusic", "title": title,
        "originalTitle": title, "artist": artist, "duration": 200, "labels": [],
        "artworkUrl": art or f"/api/img?u=https%3A%2F%2Fi.ytimg.com%2Fvi%2F{video_id}%2Fhq.jpg",
    }
    base.update(extra)
    return base
