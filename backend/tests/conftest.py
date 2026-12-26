import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="bootleg-test-")
os.environ["BOOTLEG_DATA_DIR"] = _TMP
os.environ["BOOTLEG_FRONTEND_DIST"] = os.path.join(_TMP, "no-dist")
os.environ["BOOTLEG_NO_ENV_FILE"] = "1"  # never read the owner's backend/.env in tests
os.environ["BOOTLEG_YTDLP_AUTO_UPDATE"] = "0"  # tests never run pip

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session, SQLModel, create_engine  # noqa: E402

from app import db  # noqa: E402
from app.auth import create_user  # noqa: E402


@pytest.fixture(autouse=True)
def _no_remembered_match_misses():
    from app.routers import imports

    imports._match_misses.clear()


@pytest.fixture(autouse=True)
def _fresh_login_throttles():
    """Every test client shares one address: failed logins never carry over between tests."""
    from app import auth

    auth.throttle.reset()
    auth.ip_throttle.reset()


@pytest.fixture(autouse=True)
def _fresh_overlay_state():
    """Overlay token cache and rate limits are module-level: start each test empty."""
    from app.routers import overlay

    overlay.reset_state()


@pytest.fixture(autouse=True)
def _no_artist_lookups(monkeypatch):
    """Attribution never reaches YT Music in tests; tests that need lookups patch this again."""
    from app import attribution

    async def none(_name):
        return []

    monkeypatch.setattr(attribution, "_search_artists", none)
    from app import spotify_history

    monkeypatch.setattr(spotify_history, "_search_songs", none)


@pytest.fixture(autouse=True)
def _no_search_artist_checks(monkeypatch):
    """Search never opens its listed artists in the background in tests; tests of it patch this again."""
    from app.routers import catalog

    monkeypatch.setattr(catalog, "_check_artists", lambda _artists: None)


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


@pytest.fixture(autouse=True)
def _no_catalogs(monkeypatch):
    """Spotify is not configured and Apple refuses every call unless a test patches them."""
    from app import itunes, spotify_catalog

    async def refuse(_path, _params=None):
        raise itunes.ItunesError("no Apple in tests")

    monkeypatch.setattr(itunes, "_get", refuse)
    monkeypatch.setattr(spotify_catalog, "enabled", lambda: False)


@pytest.fixture(autouse=True)
def _fresh_taste(monkeypatch):
    """Taste profiles are cached per user id, and ids restart in every test database; the
    background Unreleased warm-up never reaches YouTube unless a test turns it on."""
    from app import taste
    from app.routers import catalog

    monkeypatch.setattr(taste, "WARM_UNRELEASED", False)
    taste.clear()
    catalog.unreleased_cache.clear()


@pytest.fixture(autouse=True)
def _no_genre_lookups(monkeypatch):
    """MusicBrainz genre lookups never run in tests; tests of the worker call it directly."""
    from app import genres

    monkeypatch.setattr(genres, "schedule", lambda _names: set())


@pytest.fixture(autouse=True)
def _no_lastfm(monkeypatch):
    """Last.fm is never reached in tests (even with LASTFM_API_KEY in the shell): no key, no
    background tagging; tests of it patch these again and mock the HTTP client."""
    from app import lastfm, song_genres

    monkeypatch.setattr(lastfm, "enabled", lambda: False)
    monkeypatch.setattr(lastfm, "_paused_until", 0.0)
    monkeypatch.setattr(song_genres, "BACKFILL", False)
    song_genres.reset()


def stats_top_artists(tracks):
    """Artist rows for Track objects played once each, grouped the way /api/stats/overview groups them."""
    from types import SimpleNamespace

    from app import stats_agg as sa

    metas = {t.id: sa.Meta.from_json(t.id, t.model_dump_json(by_alias=True)) for t in tracks}
    ident = sa.build_identity(metas.values(), {})
    roll = sa.roll_up(ident, metas, {tid: sa.TrackAgg(1, 1, 0.0) for tid in metas})
    return [
        SimpleNamespace(artist=ident.artists[k].name, artist_id=ident.artists[k].artist_id, plays=acc.streams,
                        artwork_url=ident.artists[k].artwork_url)
        for k, acc in sa.ranked(roll.artists, "streams")
    ]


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


@pytest.fixture(autouse=True)
def _no_loudness_fetch(monkeypatch):
    """The background loudness /player call never reaches YouTube; tests that need it patch this again."""
    from app import youtube_service

    async def unknown(_video_id):
        return None

    monkeypatch.setattr(youtube_service, "fetch_loudness", unknown)
    youtube_service._loudness_seen.clear()


@pytest.fixture(autouse=True)
def _no_background_prewarms(monkeypatch):
    """Prewarms that would reach YouTube in the background stay off unless a test turns them on;
    the per-process memories they share are emptied between tests."""
    from app import unofficial, unreleased
    from app.routers import catalog, imports

    monkeypatch.setattr(catalog, "PREWARM_UNRELEASED", False)
    monkeypatch.setattr(catalog, "PREWARM_UNOFFICIAL", False)
    monkeypatch.setattr(catalog, "PREWARM_YOUTUBE", False)
    monkeypatch.setattr(catalog, "PERSIST_ARTIST_PAGES", False)  # tests that store pages turn it on
    monkeypatch.setattr(imports, "PREPARE_ON_RESOLVE", False)
    from app import lyrics_sync

    monkeypatch.setattr(lyrics_sync, "WARM", False)
    monkeypatch.setattr(lyrics_sync, "BACKFILL", False)
    lyrics_sync._queue.clear()
    lyrics_sync._queued.clear()
    lyrics_sync._reset_scan()
    catalog.track_cache.clear()
    catalog.related_cache.clear()
    unofficial._mb_failed.clear()
    unofficial._refresh_after.clear()
    unreleased._raw_jobs.clear()
    unreleased._failures.clear()
    from app.routers import unofficial as unofficial_router

    unofficial_router.shelf_cache.clear()
    unofficial_router._failures.clear()
    catalog._refresh_failed.clear()
    catalog.artist_youtube_cache.clear()
