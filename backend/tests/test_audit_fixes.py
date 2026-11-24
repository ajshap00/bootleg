"""Audit fixes: race-free track/like inserts, frozen audio identity, no SQLite on the event loop,
non-Latin keys, bounded caches, single-flight TTL cache, startup cache pruning, album 404s."""
import asyncio
import io
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import event
from sqlmodel import Session
from ytmusicapi.exceptions import YTMusicUserError

from app import db
from app import schemas as s
from app import stats_agg as sa
from app import unreleased
from app import youtube_service as yt
from app.cache import BoundedDict, TTLCache
from app.custom_albums import same_release
from app.models import ExternalCache, Like, TrackRow
from app.tracks_repo import upsert_track

from conftest import track

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def stored(track_id: str) -> s.Track:
    with Session(db.get_engine()) as session:
        return s.Track.model_validate_json(session.get(TrackRow, track_id).data)


# ---------------------------------------------------------------- 1. inserts and audio identity

def test_parallel_saves_of_new_tracks_never_collide(login, client):
    """Bursts of likes, plays and playlist adds of the same brand-new tracks, all at once."""
    login()
    pid = client.post("/api/playlists", json={"name": "Burst"}).json()["id"]

    async def go():
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url="http://testserver", timeout=30)
        assert (await c.post("/api/auth/login", json={"username": "alice", "password": "pw-12345"})).status_code == 200
        codes = []
        for burst in range(5):
            ids = [f"race{burst}{i:06d}x" for i in range(3)]
            calls = []
            for tid in ids:
                t = track(tid)
                calls += [c.put("/api/library/likes", json=t) for _ in range(3)]
                calls += [c.post("/api/history", json={"track": t}) for _ in range(2)]
                calls.append(c.post(f"/api/playlists/{pid}/tracks", json={"tracks": [t]}))
            codes += [r.status_code for r in await asyncio.gather(*calls)]
        await c.aclose()
        return codes

    codes = asyncio.run(go())
    assert set(codes) == {200}
    with Session(db.get_engine()) as session:
        assert len(session.exec(Like.__table__.select()).all()) == 15


def test_concurrent_upserts_in_threads(client):
    """Barrier-aligned threads with their own connections all insert one new id."""
    engine = db.get_engine()
    barrier = threading.Barrier(8)
    errors: list[BaseException] = []

    def one(i: int) -> None:
        with Session(engine) as session:
            barrier.wait()
            try:
                upsert_track(session, s.Track.model_validate(track("thread00001", title=f"Take {i}")))
                session.commit()
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

    threads = [threading.Thread(target=one, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert stored("thread00001").title.startswith("Take ")


def test_client_copy_cannot_swap_the_audio(login, client):
    login()
    assert client.post("/api/history", json={"track": track("ident000001", title="Real")}).status_code == 200
    evil = track("ident000001", title="Renamed", videoId="other000001", source="soundcloud")
    assert client.put("/api/library/likes", json=evil).status_code == 200
    row = stored("ident000001")
    assert (row.video_id, row.source) == ("ident000001", "ytmusic")
    assert row.title == "Renamed"  # metadata still refreshes
    liked = client.get("/api/library/likes").json()
    assert liked[0]["videoId"] == "ident000001"


def test_explicit_flag_kept_on_resave(login, client):
    login()
    client.post("/api/history", json={"track": track("expl0000001", explicit=True)})
    client.post("/api/history", json={"track": track("expl0000001", title="New title")})
    row = stored("expl0000001")
    assert row.explicit and row.title == "New title"


# ---------------------------------------------------------------- 2. event loop

@pytest.fixture()
def loop_queries(client):
    """SQL statements executed on a thread that is running an event loop."""
    seen: list[str] = []

    def before(conn, cursor, statement, *_a):  # noqa: ANN001
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return
        seen.append(statement.split()[0] + " " + statement[:80])

    engine = db.get_engine()
    event.listen(engine, "before_cursor_execute", before)
    yield seen
    event.remove(engine, "before_cursor_execute", before)


def test_async_routes_keep_sqlite_off_the_loop(login, client, monkeypatch, loop_queries):
    login()
    loop_queries.clear()  # login itself is a sync route
    pl = client.post("/api/playlists", json={"name": "Loop", "tracks": [track("loop0000001")]}).json()
    assert client.post(f"/api/playlists/{pl['id']}/tracks", json={"tracks": [track("loop0000002")]}).status_code == 200
    r = client.post(f"/api/playlists/{pl['id']}/cover", files={"file": ("c.png", io.BytesIO(PNG), "image/png")})
    assert r.status_code == 200

    song = s.Track.model_validate(track("loop0000003"))

    async def items(_pid):
        return "Imported", [yt.ImportItem(song, song.title, song.artist, song.duration, True, False)]

    monkeypatch.setattr(yt, "playlist_items", items)
    r = client.post("/api/import/youtube", json={"url": "https://music.youtube.com/playlist?list=PLabcdefgh12"})
    assert r.status_code == 200, r.text

    info = s.VideoInfo(video_id="mix00000001", title="Tape", channel="DJ", duration=600, description="", thumbnail="")

    async def video_info(_vid):
        return info

    monkeypatch.setattr(yt, "video_info", video_info)
    from app.routers import mixtape
    mixtape.info_cache.clear()
    assert client.get("/api/mixtape/mix00000001").status_code == 200
    assert client.put("/api/mixtape/mix00000001", json={"entries": [{"title": "A", "start": 0}]}).json()["source"] == "manual"
    assert client.delete("/api/mixtape/mix00000001").json()["source"] == "none"
    assert loop_queries == []


def test_cover_commit_failure_leaves_no_file(login, client, monkeypatch):
    from app.config import settings

    login()
    pid = client.post("/api/playlists", json={"name": "Cover"}).json()["id"]
    first = client.post(f"/api/playlists/{pid}/cover", files={"file": ("c.png", io.BytesIO(PNG), "image/png")}).json()
    old = first["coverUrl"].rsplit("/", 1)[1]
    before = set(p.name for p in settings.covers_dir.iterdir())

    real_commit = Session.commit

    def boom(self):
        raise RuntimeError("disk full")

    monkeypatch.setattr(Session, "commit", boom)
    with pytest.raises(RuntimeError):
        client.post(f"/api/playlists/{pid}/cover", files={"file": ("c.png", io.BytesIO(PNG), "image/png")})
    monkeypatch.setattr(Session, "commit", real_commit)
    assert set(p.name for p in settings.covers_dir.iterdir()) == before  # new file removed, old kept
    second = client.post(f"/api/playlists/{pid}/cover", files={"file": ("c.png", io.BytesIO(PNG), "image/png")}).json()
    names = set(p.name for p in settings.covers_dir.iterdir())
    assert old not in names and second["coverUrl"].rsplit("/", 1)[1] in names


# ---------------------------------------------------------------- 3. non-Latin keys

def test_non_latin_names_stay_apart_in_stats():
    def meta(tid, title, artist, album=None):
        return sa.Meta.from_json(tid, s.Track.model_validate(track(tid, title=title, artist=artist, album=album))
                                 .model_dump_json(by_alias=True))

    metas = [meta("jp000000001", "ラブソング", "米津玄師", "STRAY SHEEP"), meta("kr000000001", "사랑", "아이유", "꽃갈피"),
             meta("jp000000002", "夜", "米津玄師", "馬と鹿"), meta("kr000000002", "밤", "아이유", "팔레트")]
    ident = sa.build_identity(metas, {}, resolve=lambda names: {})
    assert ident.artist_of["jp000000001"] == ident.artist_of["jp000000002"] != ident.artist_of["kr000000001"]
    assert len({ident.song_of[m.id] for m in metas}) == 4
    assert len({ident.album_of[m.id] for m in metas}) == 4
    assert sa.song_title("ラブ") != sa.song_title("사랑") and sa.song_title("Song (feat. X)") == "song"


def test_non_latin_custom_album_names_are_not_the_same_release():
    assert not same_release("ラブ", "사랑")
    assert same_release("ラブ (Deluxe)", "ラブ")
    assert same_release("Tha Carter V (Deluxe)", "tha carter v")


def test_unofficial_streaming_key_keeps_non_latin_titles_apart():
    from app import unofficial

    assert unofficial._key("ラブ") != unofficial._key("사랑")
    assert unofficial._key("Sorry 4 the Wait") == "sorry4thewait"


# ---------------------------------------------------------------- 4. resolve uses the override

def test_resolve_source_searches_the_corrected_title(login, client):
    from app.routers import imports

    login()
    hist = track("spotify:h:abc", title="Wrong Title", artist="Wrong Artist", source="spotify", videoId="spotify:h:abc")
    assert client.post("/api/history", json={"track": hist}).status_code == 200
    assert client.put("/api/track-overrides/spotify:h:abc", json={"title": "Right Title", "artist": "Right Artist"}).status_code == 200
    row = asyncio.run(imports.resolve_source("spotify:h:abc"))
    assert (row.title, row.artist) == ("Right Title", "Right Artist")


# ---------------------------------------------------------------- 5. bounded caches, pruning

def test_bounded_dict_drops_least_recent():
    d: BoundedDict[str, int] = BoundedDict(3)
    for k in "abc":
        d[k] = 1
    assert d.get("a") == 1  # touched: now most recent
    d["d"] = 1
    assert list(d) == ["c", "a", "d"]
    assert d.get("b") is None and d.pop("c") == 1
    d.clear()
    assert not d


def test_module_caches_are_bounded():
    from app import sc_stream, stand_in
    from app.routers import catalog
    from app.routers import unofficial as unofficial_router

    for table in (catalog.last_artist_pages, unofficial_router.listed, unreleased._raw_cache,
                  unreleased._released_mem, stand_in._known, sc_stream._kinds):
        assert isinstance(table, BoundedDict)


def test_startup_prunes_only_expired_stream_rows(client):
    engine = db.get_engine()
    old = datetime.now(timezone.utc) - timedelta(days=2)
    with Session(engine) as session:
        for key, when in [("stream-url:old", old), ("stream-url:new", datetime.now(timezone.utc)),
                          ("mb:old", old), ("stream-urlx", old)]:
            session.merge(ExternalCache(key=key, value_json="{}", fetched_at=when))
        session.commit()
    assert db.prune_external_cache(engine) == 1
    assert db.prune_external_cache(engine) == 0  # idempotent
    with Session(engine) as session:
        assert {k for k in ("stream-url:old", "stream-url:new", "mb:old", "stream-urlx") if session.get(ExternalCache, k)} \
            == {"stream-url:new", "mb:old", "stream-urlx"}


# ---------------------------------------------------------------- 6. partial released set

def test_partial_released_set_is_reported_partial(monkeypatch):
    for d in (unreleased._released_mem, unreleased._released_jobs):
        d.clear()

    async def partial(browse_id, raw, name):
        return {"songa"}, False

    writes = []
    monkeypatch.setattr(unreleased, "_collect_released", partial)
    monkeypatch.setattr(unreleased, "write_cache", lambda *a: writes.append(a))
    monkeypatch.setattr(unreleased, "read_cache", lambda *a: None)

    async def go():
        first = await unreleased.released_titles("UCpartial", {}, "X", wait=1.0)
        second = await unreleased.released_titles("UCpartial", {}, "X", wait=1.0)  # from memory
        return first, second

    first, second = asyncio.run(go())
    assert first == ({"songa"}, False) and second == ({"songa"}, False)
    assert writes == []


# ---------------------------------------------------------------- 7. single flight

def test_ttl_cache_single_flight_and_errors_not_cached():
    cache: TTLCache[int] = TTLCache(60)
    calls = 0

    async def slow() -> int:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.05)
        return 7

    async def failing() -> int:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.01)
        raise ValueError("upstream down")

    async def go():
        nonlocal calls
        assert await asyncio.gather(*(cache.get_or_set("k", slow) for _ in range(10))) == [7] * 10
        assert calls == 1
        calls = 0
        results = await asyncio.gather(*(cache.get_or_set("e", failing) for _ in range(5)), return_exceptions=True)
        assert calls == 1 and all(isinstance(r, ValueError) for r in results)
        assert await cache.get_or_set("e", slow) == 7  # the failure was not cached
        # A cancelled waiter does not cancel the shared call.
        waiter = asyncio.ensure_future(cache.get_or_set("c", slow))
        other = asyncio.ensure_future(cache.get_or_set("c", slow))
        await asyncio.sleep(0.01)
        waiter.cancel()
        assert await other == 7

    asyncio.run(go())
    cache.clear()
    assert cache.get("k") is None and not cache._inflight


# ---------------------------------------------------------------- 8/9. artist and album pages

class _FakeYTM:
    def __init__(self, exc: BaseException) -> None:
        self.exc = exc

    def get_album(self, _browse_id):
        raise self.exc


@pytest.mark.parametrize("exc,status", [
    (KeyError("Unable to find 'contents' using path ['contents', 'twoColumnBrowseResultsRenderer'] on {}"), 404),
    (YTMusicUserError("Invalid album browseId provided, must start with MPRE."), 404),
    (KeyError("Unable to find 'musicResponsiveHeaderRenderer' using path ['contents', 'x'] on {}"), 502),
    (ConnectionError("network down"), 502),
])
def test_unknown_album_is_404_but_upstream_failures_stay_502(login, client, monkeypatch, exc, status):
    from app.routers import catalog

    login()
    catalog.album_cache.clear()
    monkeypatch.setattr(yt, "_ytmusic", lambda: _FakeYTM(exc))
    r = client.get("/api/album/MPREb_nothere0001")
    assert r.status_code == status, r.text
    if status == 404:
        assert r.json()["error"] == "not_found"


def test_unknown_artist_is_404(login, client, monkeypatch):
    class NoArtist:
        def get_artist(self, _bid):
            raise KeyError("Unable to find 'contents' using path ['contents'] on {}")

        def get_user(self, _bid):
            raise KeyError("contents")

    from app.routers import catalog

    login()
    catalog.artist_cache.clear()
    monkeypatch.setattr(yt, "_ytmusic", lambda: NoArtist())
    r = client.get("/api/artist/UCnothere000000000000000")
    assert r.status_code == 404  # "not_an_artist": the UI shows not found


class _ShelfOnly:
    """An artist whose Songs playlist call fails (throttled): only the page shelf, no durations."""

    def __init__(self, songs_browse_id):
        self.songs_browse_id = songs_browse_id

    def get_artist(self, _bid):
        item = {"videoId": "shelf000001", "title": "Song", "artists": [{"name": "Shelf", "id": "UCshelf"}],
                "videoType": "MUSIC_VIDEO_TYPE_ATV"}
        return {"name": "Shelf", "songs": {"browseId": self.songs_browse_id, "results": [item]}}

    def get_playlist(self, *_a, **_k):
        raise ConnectionError("throttled")


@pytest.mark.parametrize("songs_browse_id,brief", [("VLsongs", True), (None, False)])
def test_failed_songs_call_caches_artist_briefly(monkeypatch, songs_browse_id, brief):
    from app.routers import catalog

    catalog.artist_cache.clear()
    monkeypatch.setattr(yt, "_ytmusic", lambda: _ShelfOnly(songs_browse_id))
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    page = asyncio.run(catalog.artist_page("UCshelf"))
    assert [t.duration for t in page.top_songs] == [0.0]
    expires = catalog.artist_cache._items["UCshelf"][0] - time.monotonic()
    assert (expires <= catalog.DEGRADED_TTL) is brief

