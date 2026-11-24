"""Spotify listening-history import (privacy data download), all-time stats and SQL aggregation."""
import asyncio
import io
import json
import random
import time
import zipfile
from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine, inspect, text
from sqlmodel import Session

from app import attribution, db
from app import schemas as s
from app import spotify_history as sh
from app.external_cache import write_cache
from app.models import TrackRow
from conftest import track

NOW = datetime.now(timezone.utc).replace(microsecond=0)


def ext(title, artist, ms=200_000, at=None, uri="auto", album="Album", **extra):
    at = at or NOW - timedelta(days=1)
    if uri == "auto":
        uri = f"spotify:track:{abs(hash((title, artist))) % 10**12:012d}AbCd"
    row = {
        "ts": at.strftime("%Y-%m-%dT%H:%M:%SZ"), "ms_played": ms, "master_metadata_track_name": title,
        "master_metadata_album_artist_name": artist, "master_metadata_album_album_name": album,
        "spotify_track_uri": uri, "reason_start": "trackdone", "reason_end": "trackdone", "skipped": False,
        "shuffle": False, "offline": False, "platform": "ios", "episode_name": None,
    }
    row.update(extra)
    return row


def podcast(at=None):
    return ext(None, None, at=at, uri=None, album=None, episode_name="Episode 1",
               spotify_episode_uri="spotify:episode:xyz")


def short(title, artist, ms=200_000, at=None):
    at = at or NOW - timedelta(days=1)
    return {"endTime": at.strftime("%Y-%m-%d %H:%M"), "artistName": artist, "trackName": title, "msPlayed": ms}


def upload(client, *files):
    parts = [("files", (name, data if isinstance(data, bytes) else json.dumps(data).encode(), "application/json"))
             for name, data in files]
    return client.post("/api/import/spotify-history", files=parts)


def zipped(entries: dict[str, object]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data if isinstance(data, (bytes, str)) else json.dumps(data))
    return buf.getvalue()


def test_extended_history_threshold_and_podcasts(login, client):
    login()
    rows = [ext("Song A", "Artist X", at=NOW - timedelta(days=3)), ext("Song A", "Artist X", at=NOW - timedelta(days=2)),
            ext("Song B", "Artist Y", ms=29_999), ext("Song C", "Artist Y", ms=30_000), podcast()]
    r = upload(client, ("Streaming_History_Audio_2024.json", rows))
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["playsImported"] == 3 and rep["playsSkippedShort"] == 1 and rep["skippedOther"] == 1
    assert rep["duplicates"] == 0 and rep["tracks"] == 2 and rep["artists"] == 2
    assert rep["range"]["from"].startswith((NOW - timedelta(days=3)).strftime("%Y-%m-%d"))
    hist = client.get("/api/history").json()
    assert len(hist) == 3 and {h["track"]["source"] for h in hist} == {"spotify"}
    t = hist[0]["track"]
    assert t["id"].startswith("spotify:") and t["id"] == t["videoId"] and t["artworkUrl"] is None
    stats = client.get("/api/stats/overview?days=30").json()
    assert stats["totals"]["streams"] == 3 and stats["totals"]["seconds"] == 430  # seconds actually played
    assert stats["tracks"][0]["track"]["title"] == "Song A" and stats["tracks"][0]["streams"] == 2
    assert stats["artists"][0]["name"] == "Artist X" and stats["artists"][0]["streams"] == 2


def test_account_data_format_uses_hash_ids(login, client):
    login()
    rows = [short("Song", "Artist"), short("Song", "artist", at=NOW - timedelta(hours=3)), short("Skip", "Artist", ms=5000)]
    rep = upload(client, ("StreamingHistory_music_0.json", rows)).json()
    assert rep["playsImported"] == 2 and rep["skipsAdded"] == 0 and rep["playsSkippedShort"] == 1 and rep["tracks"] == 1
    ids = {h["track"]["id"] for h in client.get("/api/history").json()}
    assert len(ids) == 1 and next(iter(ids)).startswith("spotify:h:")


def test_zip_reads_only_history_files(login, client):
    login()
    data = zipped({
        "Spotify Extended Streaming History/Streaming_History_Audio_2023.json": [ext("A", "X")],
        "Spotify Extended Streaming History/Streaming_History_Audio_2024_1.json": [ext("B", "X")],
        "Spotify Extended Streaming History/Streaming_History_Video_2024.json": [ext("V", "X")],
        "Spotify Extended Streaming History/ReadMeFirst.pdf": b"%PDF",
        "Spotify Account Data/StreamingHistory_podcast_0.json": [short("Ep", "Show")],
    })
    rep = upload(client, ("my_spotify_data.zip", data)).json()
    assert rep["playsImported"] == 2 and rep["tracks"] == 2


def test_zip_bomb_and_bad_input_rejected(login, client, monkeypatch):
    login()
    monkeypatch.setattr(sh, "MAX_JSON", 1000)
    big = zipped({"Streaming_History_Audio_1.json": json.dumps([ext("A", "X")] * 200)})
    assert len(big) < 1000
    r = upload(client, ("export.zip", big))
    assert r.status_code == 413
    monkeypatch.setattr(sh, "MAX_JSON", 10**8)
    assert upload(client, ("x.json", b"{not json")).status_code == 400
    assert upload(client, ("x.json", {"a": 1})).status_code == 400
    assert upload(client, ("x.json", [{"foo": 1}])).status_code == 400
    assert upload(client, ("x.zip", b"PK\x03\x04garbage")).status_code == 400


def test_reimport_is_idempotent_and_newer_export_adds_only_new(login, client):
    login()
    old = [ext("A", "X", at=NOW - timedelta(days=d)) for d in (10, 9, 8)]
    assert upload(client, ("a.json", old)).json()["playsImported"] == 3
    again = upload(client, ("a.json", old), ("b.json", old)).json()  # same file twice in one upload too
    assert again["playsImported"] == 0 and again["duplicates"] == 6
    assert again["tracks"] == 0 and again["artists"] == 0  # counts describe what this upload added
    newer = old + [ext("A", "X", at=NOW - timedelta(days=1)), ext("B", "Y", at=NOW - timedelta(days=2))]
    rep = upload(client, ("c.json", newer)).json()
    assert rep["playsImported"] == 2 and rep["duplicates"] == 3
    assert rep["tracks"] == 2 and rep["artists"] == 2
    assert client.get("/api/stats/overview?days=0").json()["totals"]["streams"] == 5


def test_extended_supersedes_account_data_in_its_span(login, client):
    login()
    t1, t2 = NOW - timedelta(days=5, minutes=3), NOW - timedelta(days=100)
    assert upload(client, ("s.json", [short("A", "X", at=t1), short("Old", "X", at=t2)])).json()["playsImported"] == 2
    rep = upload(client, ("e.json", [ext("A", "X", at=t1 + timedelta(seconds=20)), ext("B", "X", at=NOW - timedelta(days=50))])).json()
    assert rep["playsImported"] == 2
    titles = sorted(h["track"]["title"] for h in client.get("/api/history").json())
    assert titles == ["A", "B", "Old"]  # short "A" (inside the extended span) replaced; "Old" kept
    rep = upload(client, ("s2.json", [short("A", "X", at=t1)])).json()
    assert rep["playsImported"] == 0 and rep["duplicates"] == 1


def test_undo_removes_only_imported_plays(login, client):
    login()
    client.post("/api/history", json={"track": track("a1111111111", artist="Live")})
    upload(client, ("a.json", [ext("A", "X"), ext("B", "X")]))
    assert client.delete("/api/import/spotify-history").json() == {"removed": 2}
    hist = client.get("/api/history").json()
    assert [h["track"]["id"] for h in hist] == ["a1111111111"]


def test_imports_are_per_user(login, client, make_user):
    login("alice")
    upload(client, ("a.json", [ext("A", "X")]))
    client.post("/api/auth/logout")
    login("bob")
    assert upload(client, ("a.json", [ext("A", "X")])).json()["playsImported"] == 1
    assert client.delete("/api/import/spotify-history").json() == {"removed": 1}


def test_all_time_stats(login, client):
    login()
    upload(client, ("a.json", [ext("Old", "X", at=NOW - timedelta(days=800)), ext("New", "Y", at=NOW - timedelta(days=2))]))
    client.post("/api/history", json={"track": track("a1111111111", artist="Live")})
    assert client.get("/api/stats/overview?days=30").json()["totals"]["streams"] == 2
    assert client.get("/api/stats/overview?days=365").json()["totals"]["streams"] == 2
    every = client.get("/api/stats/overview?days=0").json()
    assert every["range"]["days"] == 0 and every["totals"]["streams"] == 3 and every["totals"]["seconds"] == 600
    assert client.get("/api/stats/overview?days=-1").status_code == 422


WAYNE = "UCO9zJy7HWrIS3ojB4Lr7Yqw"


def test_spotify_artist_merges_with_ytmusic_artist_via_cache(login, client):
    login()
    write_cache("attr:artist:lilwayne", {"v": {"name": "Lil Wayne", "id": WAYNE}})
    client.post("/api/history", json={"track": track("a1111111111", artist="Lil Wayne", artistId=WAYNE)})
    upload(client, ("a.json", [ext("A Milli", "Lil Wayne"), ext("Lollipop", "lil wayne", at=NOW - timedelta(days=2))]))
    stored = [h["track"] for h in client.get("/api/history").json() if h["track"]["source"] == "spotify"]
    assert {t["artistId"] for t in stored} == {WAYNE}  # credited at import from the cache
    top = client.get("/api/stats/overview?days=0").json()["artists"]
    assert [(a["name"], a["artistId"], a["streams"]) for a in top] == [("Lil Wayne", WAYNE, 3)]


def test_background_credits_store_artist_ids(login, client, monkeypatch):
    login()
    monkeypatch.setattr(sh, "schedule_credits", lambda: None)  # run it here, deterministically
    upload(client, ("a.json", [ext("Song", "Chief Keef"), ext("Other", "Nobody Known")]))
    looked: list[str] = []

    async def search(name):
        looked.append(name)
        return [s.ArtistSummary(browse_id="UCkeef", name="Chief Keef")] if name == "Chief Keef" else []

    monkeypatch.setattr(attribution, "_search_artists", search)
    assert asyncio.run(sh.credit_artists(pause=0)) == 1
    assert sorted(looked) == ["Chief Keef", "Nobody Known"]
    with Session(db.get_engine()) as session:
        data = {r.id: json.loads(r.data) for r in session.query(TrackRow).all()}
    assert sorted(d.get("artistId") or "" for d in data.values()) == ["", "UCkeef"]
    looked.clear()
    assert asyncio.run(sh.credit_artists(pause=0)) == 0 and looked == []  # misses are cached too
    client.post("/api/history", json={"track": track("b2222222222", artist="Chief Keef", artistId="UCkeef")})
    top = client.get("/api/stats/overview?days=0").json()["artists"]
    assert (top[0]["artistId"], top[0]["streams"]) == ("UCkeef", 2)


def test_sql_aggregation_matches_row_by_row(login, client):
    login()
    rng = random.Random(7)
    rows, expect_plays, expect_secs = [], {}, 0.0
    for i in range(300):
        title, artist = f"T{rng.randrange(20)}", f"A{rng.randrange(6)}"
        ms = rng.choice([10_000, 45_000, 180_000])
        rows.append(ext(title, artist, ms=ms, at=NOW - timedelta(days=rng.randrange(1, 900), seconds=i)))
        if ms >= 30_000:
            expect_plays[artist] = expect_plays.get(artist, 0) + 1
            expect_secs += ms / 1000
    upload(client, ("a.json", rows))
    for _ in range(3):
        client.post("/api/history", json={"track": track("a1111111111", artist="A0")})
    expect_plays["A0"] += 3
    st = client.get("/api/stats/overview?days=0").json()
    assert st["totals"]["streams"] == sum(expect_plays.values())
    assert abs(st["totals"]["seconds"] - (expect_secs + 600)) < 1e-6
    got = {a["name"]: a["streams"] for a in st["artists"]}
    assert got == expect_plays


def test_resolve_returns_playable_match(login, client, monkeypatch):
    from app.routers import imports

    login()
    upload(client, ("a.json", [ext("Song", "Artist")]))
    sid = client.get("/api/history").json()[0]["track"]["id"]
    playable = s.Track.model_validate(track("p1111111111", title="Song", artist="Artist"))
    seen = []

    async def match(row, mode="full"):
        seen.append((row.title, row.artist))
        return imports.MatchResult(playable, 0.95)

    monkeypatch.setattr(imports, "match_row", match)
    r = client.get(f"/api/spotify-track/{sid}/resolve")
    assert r.status_code == 200 and r.json()["videoId"] == "p1111111111" and seen == [("Song", "Artist")]

    async def weak(row, mode="full"):
        return imports.MatchResult(playable, 0.1)

    monkeypatch.setattr(imports, "match_row", weak)
    assert client.get(f"/api/spotify-track/{sid}/resolve").status_code == 404
    assert client.get("/api/spotify-track/a1111111111/resolve").status_code == 404


def test_stats_never_trigger_matching(login, client, monkeypatch):
    from app.routers import imports

    login()
    upload(client, ("a.json", [ext("Song", "Artist")]))

    async def boom(*_a, **_k):
        raise AssertionError("matched")

    monkeypatch.setattr(imports, "match_row", boom)
    assert client.get("/api/stats/overview?days=0").status_code == 200
    assert client.get("/api/history").status_code == 200


def test_migration_adds_columns_to_old_database(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE history (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
                             "track_id VARCHAR NOT NULL, played_at DATETIME NOT NULL, position FLOAT)")
        conn.exec_driver_sql("INSERT INTO history (user_id, track_id, played_at) VALUES (1, 't', '2025-01-01 00:00:00')")
        conn.exec_driver_sql("INSERT INTO history (user_id, track_id, played_at) VALUES (1, 't', '2025-01-01 00:00:00')")
    db.migrate(engine)
    db.migrate(engine)  # idempotent
    cols = {c["name"] for c in inspect(engine).get_columns("history")}
    assert {"source", "seconds"} <= cols
    names = {i["name"] for i in inspect(engine).get_indexes("history")}
    assert {"ix_history_user_played", "ux_history_import"} <= names
    with engine.begin() as conn:  # live duplicates stay legal; imported ones are unique
        assert conn.execute(text("SELECT COUNT(*) FROM history")).scalar() == 2
        conn.exec_driver_sql("INSERT OR IGNORE INTO history (user_id, track_id, played_at, source) VALUES (1, 't', '2025-01-02 00:00:00', 'spotify_import')")
        conn.exec_driver_sql("INSERT OR IGNORE INTO history (user_id, track_id, played_at, source) VALUES (1, 't', '2025-01-02 00:00:00', 'spotify_import')")
        assert conn.execute(text("SELECT COUNT(*) FROM history")).scalar() == 3


def test_performance_100k_rows(login, client):
    login()
    rng = random.Random(1)
    artists = [f"Artist {i}" for i in range(3000)]
    songs = [(f"Song {i}", rng.choice(artists), f"spotify:track:{i:022d}") for i in range(15000)]
    start = NOW - timedelta(days=3000)
    files = []
    for f in range(5):
        rows = []
        for i in range(20000):
            title, artist, uri = rng.choice(songs)
            at = start + timedelta(seconds=(f * 20000 + i) * 1200)
            rows.append(ext(title, artist, ms=rng.choice([20_000, 120_000, 210_000]), at=at, uri=uri))
        files.append((f"Streaming_History_Audio_{f}.json", json.dumps(rows).encode()))
    t0 = time.perf_counter()
    rep = upload(client, *files).json()
    took = time.perf_counter() - t0
    assert rep["playsImported"] + rep["playsSkippedShort"] == 100_000
    assert took < 10, took
    t0 = time.perf_counter()
    st = client.get("/api/stats/overview?days=0&limit=10").json()
    took = time.perf_counter() - t0
    assert st["totals"]["streams"] == rep["playsImported"] and len(st["artists"]) == 10
    assert took < 1, took


def test_non_latin_names_get_distinct_ids_and_their_own_lookups(login, client, monkeypatch):
    login()
    monkeypatch.setattr(sh, "schedule_credits", lambda: None)
    rows = [short("First Love", "宇多田ヒカル"), short("Кукушка", "Кино", at=NOW - timedelta(hours=2))]
    rep = upload(client, ("StreamingHistory_music_0.json", rows)).json()
    assert rep["tracks"] == 2 and rep["artists"] == 2
    looked: list[str] = []

    async def search(name):
        looked.append(name)
        # A result whose name norm() also empties must not match a different non-Latin name.
        return [s.ArtistSummary(browse_id="UCwrong", name="ВИА Гра"), s.ArtistSummary(browse_id="UCkino", name="КИНО")]

    monkeypatch.setattr(attribution, "_search_artists", search)
    assert asyncio.run(sh.credit_artists(pause=0)) == 1
    assert sorted(looked) == ["Кино", "宇多田ヒカル"]  # one lookup each: keys do not collide
    top = client.get("/api/stats/overview?days=0").json()["artists"]
    assert sorted(a["name"] for a in top) == ["Кино", "宇多田ヒカル"]
    kino = next(a for a in top if a["name"] == "Кино")
    assert kino["artistId"] == "UCkino"
    assert sh._cache_key("Кино") != sh._cache_key("宇多田ヒカル")


def test_estimate_duration_ignores_overshooting_plays():
    # Five full plays near 241 s, one paused play that ran long, one partial play.
    assert 240 <= sh.estimate_duration([241.2, 241.7, 240.9, 241.5, 446.1, 241.3, 95.0]) <= 242.5
    assert sh.estimate_duration([180.0]) == 180.0
    assert sh.estimate_duration([60.0, 200.0]) == 200.0
    # Repeated skips at the same spot don't shorten the song.
    assert 180 <= sh.estimate_duration([45.0, 45.2, 45.1, 180.0, 180.3]) <= 181
