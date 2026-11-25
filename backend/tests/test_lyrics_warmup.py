"""The "Synced" tag warm-up: search results jump the queue, and a backfill covers every known song."""
import asyncio

from sqlmodel import Session

from app import db
from app import external_cache
from app import lyrics_sync
from app import schemas as s
from app import spotify_match as sm
from app.models import HistoryRow, TrackRow, User
from app.routers import catalog

SP_ID = "4uLU6hMCjMI75M1A2tKUQC"  # a 22-character catalog id


def run(coro):
    return asyncio.run(coro)


def yt_track(vid, title="Song", artist="Art", duration=200.0, **kw):
    return s.Track(id=vid, video_id=vid, source=kw.pop("source", "ytmusic"), title=title,
                   original_title=title, artist=artist, duration=duration, **kw)


def test_search_queues_results_at_the_front(login, client, monkeypatch):
    login()
    monkeypatch.setattr(lyrics_sync, "WARM", True)
    lyrics_sync.enqueue_jobs([lyrics_sync.Job("shelfsong01", "Old", "Art", 200)])  # a shelf, queued earlier
    songs = [yt_track("aaaaaaaaaaa"), yt_track("bbbbbbbbbbb")]

    async def fake_search(_q):
        return s.SearchResults(query="q", songs=songs, top=s.TopResult(type="track", track=yt_track("ccccccccccc"))), False

    async def fake_youtube(_q):
        return [yt_track("ddddddddddd")], False

    monkeypatch.setattr(catalog.spc, "enabled", lambda: False)
    monkeypatch.setattr(catalog.yt, "search_with_status", fake_search)
    monkeypatch.setattr(catalog.yt, "search_youtube_only", fake_youtube)
    assert client.get("/api/search", params={"q": "warmup query"}).status_code == 200
    assert [j.vid for j in lyrics_sync._queue] == ["ccccccccccc", "aaaaaaaaaaa", "bbbbbbbbbbb", "shelfsong01"]
    assert client.get("/api/search/youtube", params={"q": "warmup query"}).status_code == 200
    assert lyrics_sync._queue[0].vid == "ddddddddddd"
    # Searching again queues nothing twice.
    client.get("/api/search", params={"q": "warmup query"})
    assert len(lyrics_sync._queue) == len(set(lyrics_sync._queued)) == 5


def _store(client, tracks, plays):
    """A user who played these tracks (id -> play count)."""
    with Session(db.get_engine()) as session:
        user = User(username="bob", password_hash="x")
        session.add(user)
        for t in tracks:
            session.add(TrackRow(id=t.id, data=t.model_dump_json(by_alias=True)))
        session.flush()
        for tid, n in plays.items():
            session.add_all(HistoryRow(user_id=user.id, track_id=tid) for _ in range(n))
        session.commit()


def test_backfill_maps_placeholders_and_skips_unresolved_and_stored(client, monkeypatch):
    monkeypatch.setattr(lyrics_sync, "BACKFILL", True)
    imported = yt_track(f"spotify:{SP_ID}", title="Imported", artist="Singer", duration=0, source="spotify")
    never = yt_track("spotify:h:neverresolved", title="Never", artist="Nobody", duration=0, source="spotify")
    own, known = yt_track("owntrack001"), yt_track("knowntrack1")
    _store(client, [imported, never, own, known], {own.id: 1, imported.id: 5, never.id: 3, known.id: 2})
    # The resolve path once matched the imported track (title and artist only, as imported).
    match = yt_track("resolvedvid", title="Imported", artist="Singer", duration=210)
    external_cache.write_cache(sm.cache_key(sm.CsvRow("Imported", "Singer", None, None), "full"),
                               {"match": match.model_dump(mode="json"), "confidence": 1.0, "alternatives": []})
    run(lyrics_sync.record("knowntrack1", None))  # looked up already, "none fit" still fresh

    async def drain():
        out = []
        while (j := await lyrics_sync._next_job()) is not None:
            out.append(j)
        return out

    jobs = run(drain())
    assert jobs == [lyrics_sync.Job("resolvedvid", "Imported", "Singer", 210), lyrics_sync.Job("owntrack001", "Song", "Art", 200)]
    assert run(lyrics_sync._next_job()) is None  # nothing again until the next scan is due


def test_front_queue_runs_before_the_backfill(client, monkeypatch):
    monkeypatch.setattr(lyrics_sync, "WARM", True)
    monkeypatch.setattr(lyrics_sync, "BACKFILL", True)
    _store(client, [yt_track("backfill001")], {"backfill001": 1})

    async def order():
        first = await lyrics_sync._next_job()  # the scan loads the backfill
        lyrics_sync.enqueue([yt_track("asked000001")], first=True)
        return [first, await lyrics_sync._next_job(), await lyrics_sync._next_job()]

    lyrics_sync._reset_scan()
    lyrics_sync.enqueue([yt_track("searched001")], first=True)
    got = run(order())
    assert [j.vid if j else None for j in got] == ["searched001", "asked000001", "backfill001"]


def test_backfill_leaves_the_day_cap_reserve_to_the_front(client, monkeypatch):
    """Past MAX_PER_DAY - FRONT_RESERVE calls the loop only takes front jobs."""
    monkeypatch.setattr(lyrics_sync, "WARM", True)
    monkeypatch.setattr(lyrics_sync, "BACKFILL", True)
    monkeypatch.setattr(lyrics_sync, "MAX_PER_DAY", 3)
    monkeypatch.setattr(lyrics_sync, "FRONT_RESERVE", 1)
    monkeypatch.setattr(lyrics_sync, "PAUSE", 0)
    ids = [f"backfill00{i}" for i in range(5)]
    _store(client, [yt_track(v) for v in ids], {v: 1 for v in ids})
    called = []

    async def fake_warm(_client, job):
        called.append(job.vid)
        return True

    monkeypatch.setattr(lyrics_sync, "warm_one", fake_warm)

    async def scenario():
        task = asyncio.create_task(lyrics_sync.run_forever(None))
        await asyncio.sleep(0.2)
        before = list(called)
        lyrics_sync.enqueue([yt_track("searched001")], first=True)
        await asyncio.sleep(0.2)
        task.cancel()
        return before

    monkeypatch.setattr(lyrics_sync, "_wake", asyncio.Event())  # bound to this test's loop
    before = run(scenario())
    newest = ids[::-1][:2]  # equal play counts: most recently played first
    assert before == newest  # the backfill stopped one call short of the cap
    assert called == [*newest, "searched001"]
