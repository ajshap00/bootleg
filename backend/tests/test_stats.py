"""Listening stats API: ranges, streams vs minutes, album merge, drill-downs, genres, timeline, speed."""
from __future__ import annotations

import asyncio
import json
import random
import time
from datetime import date, datetime, timedelta, timezone
from urllib.parse import quote

import pytest
from sqlmodel import Session

from app import db, genres
from app import stats_agg as sa
from app.external_cache import write_cache
from app.models import HistoryRow, TrackRow, User
from conftest import track

NOW = datetime.now(timezone.utc).replace(microsecond=0)
WAYNE = "UCO9zJy7HWrIS3ojB4Lr7Yqw"


def uid(name: str = "alice") -> int:
    with Session(db.get_engine()) as session:
        return next(u.id for u in session.query(User).all() if u.username == name)


def put_tracks(*tracks: dict) -> None:
    with Session(db.get_engine()) as session:
        for t in tracks:
            session.merge(TrackRow(id=t["id"], data=json.dumps(t)))
        session.commit()


def play(t: dict, *, at: datetime, seconds: float | None = None, user: str = "alice", n: int = 1) -> None:
    with Session(db.get_engine()) as session:
        for i in range(n):
            session.add(HistoryRow(user_id=uid(user), track_id=t["id"], played_at=at + timedelta(seconds=i), seconds=seconds,
                                   source="spotify_import" if seconds is not None else None))
        session.commit()


def spotify(sid: str, title: str, artist: str, album: str | None = None, artist_id: str | None = None) -> dict:
    return track(f"spotify:{sid}", title=title, artist=artist, source="spotify", id=f"spotify:{sid}", album=album,
                 artistId=artist_id, artworkUrl=None, duration=200)


def get(client, path: str, **q):
    r = client.get(path, params=q)
    assert r.status_code == 200, r.text
    return r.json()


# ---------------------------------------------------------------- ranges

def test_ranges_presets_custom_and_validation(login, client):
    login()
    a = track("a1111111111", title="A", artist="X", duration=100)
    put_tracks(a)
    for days_ago in (1, 20, 60, 400):
        play(a, at=NOW - timedelta(days=days_ago))
    assert get(client, "/api/stats/overview", days=7)["totals"]["streams"] == 1
    assert get(client, "/api/stats/overview")["totals"]["streams"] == 2  # default: 30 days
    assert get(client, "/api/stats/overview", days=90)["totals"]["streams"] == 3
    every = get(client, "/api/stats/overview", days=0)
    assert every["totals"]["streams"] == 4 and every["range"]["days"] == 0 and every["range"]["start"] is None
    d20 = (NOW - timedelta(days=20)).date()
    custom = get(client, "/api/stats/overview", **{"from": d20.isoformat(), "to": d20.isoformat()})
    assert custom["totals"]["streams"] == 1 and custom["range"] == {"days": None, "start": d20.isoformat(), "end": d20.isoformat()}
    assert custom["timeline"]["bucket"] == "day" and len(custom["timeline"]["points"]) == 1
    wide = get(client, "/api/stats/overview", **{"from": (NOW - timedelta(days=70)).date().isoformat(), "to": d20.isoformat()})
    assert wide["totals"]["streams"] == 2
    for bad in ({"days": 5}, {"days": -1}, {"from": "2025-02-01", "to": "2025-01-01"}, {"from": "2025-01-01"},
                {"days": 7, "from": "2025-01-01", "to": "2025-01-02"}, {"from": "nope", "to": "2025-01-01"}):
        assert client.get("/api/stats/overview", params=bad).status_code == 422, bad


def test_timezone_moves_plays_across_days(login, client):
    login()
    a = track("a1111111111", title="A", artist="X")
    put_tracks(a)
    day = (NOW - timedelta(days=3)).date()
    play(a, at=datetime.combine(day, datetime.min.time(), timezone.utc) + timedelta(hours=2))  # 02:00 UTC
    q = {"from": day.isoformat(), "to": day.isoformat()}
    assert get(client, "/api/stats/overview", **q)["totals"]["streams"] == 1
    # 02:00 UTC is still the previous evening at UTC-5.
    assert get(client, "/api/stats/overview", **q, tz=-300)["totals"]["streams"] == 0
    prev = (day - timedelta(days=1)).isoformat()
    west = get(client, "/api/stats/overview", **{"from": prev, "to": prev}, tz=-300)
    assert west["totals"]["streams"] == 1 and west["timeline"]["points"] == [{"start": prev, "streams": 1, "seconds": 200.0}]


@pytest.mark.parametrize("tz", [-300, 0, 330])
def test_day_ranges_are_calendar_days_in_the_users_zone(login, client, monkeypatch, tz):
    """"Last 7 days" = today and the 6 days before it, from local midnight: 7 timeline points."""
    from app.routers import stats as stats_router
    login()
    a = track("a1111111111", title="A", artist="X", duration=60)
    put_tracks(a)
    offset = timedelta(minutes=tz)
    now = datetime(2026, 3, 10, 1, 30, tzinfo=timezone.utc)
    monkeypatch.setattr(stats_router, "_now", lambda: now)
    today = (now + offset).date()
    first = today - timedelta(days=6)
    midnight = datetime.combine(first, datetime.min.time(), timezone.utc) - offset  # local midnight, in UTC
    play(a, at=midnight + timedelta(minutes=1))  # first minute of the range
    play(a, at=midnight - timedelta(minutes=1), n=2)  # last minute of the day before: outside
    week = get(client, "/api/stats/overview", days=7, tz=tz)
    pts = week["timeline"]["points"]
    assert week["range"] == {"days": 7, "start": first.isoformat(), "end": today.isoformat()}
    assert [p["start"] for p in pts] == [(first + timedelta(days=i)).isoformat() for i in range(7)]
    assert week["totals"]["streams"] == 1 and pts[0]["streams"] == 1
    month = get(client, "/api/stats/overview", days=30, tz=tz)
    assert len(month["timeline"]["points"]) == 30 and month["totals"]["streams"] == 3
    assert month["range"]["start"] == (today - timedelta(days=29)).isoformat()


def test_timeline_buckets_and_days_active(login, client):
    login()
    a = track("a1111111111", title="A", artist="X", duration=60)
    put_tracks(a)
    play(a, at=NOW - timedelta(days=2), n=3)
    play(a, at=NOW - timedelta(days=5))
    play(a, at=NOW - timedelta(days=300))
    month = get(client, "/api/stats/overview", days=30)
    pts = month["timeline"]["points"]
    assert month["timeline"]["bucket"] == "day" and 30 <= len(pts) <= 32 and sum(p["streams"] for p in pts) == 4
    assert sum(p["seconds"] for p in pts) == 240 and month["totals"]["daysActive"] == 2
    year = get(client, "/api/stats/overview", days=365)["timeline"]
    assert year["bucket"] == "week" and sum(p["streams"] for p in year["points"]) == 5
    assert all(date.fromisoformat(p["start"]).weekday() == 0 for p in year["points"])


def test_timeline_pure_month_buckets():
    daily = {date(2020, 1, 31): sa.Acc(2, 10), date(2020, 2, 1): sa.Acc(1, 5), date(2023, 12, 31): sa.Acc(1, 1)}
    bucket, points = sa.timeline(daily, date(2020, 1, 15), date(2024, 1, 2))
    assert bucket == "month" and points[0][0] == date(2020, 1, 1) and points[-1][0] == date(2024, 1, 1)
    got = {d: a.streams for d, a in points if a.streams}
    assert got == {date(2020, 1, 1): 2, date(2020, 2, 1): 1, date(2023, 12, 1): 1}


# ---------------------------------------------------------------- metrics

def test_streams_vs_minutes_ordering(login, client):
    login()
    many_short = spotify("1", "Short", "Shorty")  # 5 plays x 40 s = 200 s
    few_long = spotify("2", "Long", "Longy")  # 2 plays x 600 s = 1200 s
    put_tracks(many_short, few_long)
    play(many_short, at=NOW - timedelta(days=1), seconds=40, n=5)
    play(few_long, at=NOW - timedelta(days=2), seconds=600, n=2)
    by_streams = get(client, "/api/stats/overview", sort="streams")
    by_minutes = get(client, "/api/stats/overview", sort="minutes")
    assert [t["track"]["title"] for t in by_streams["tracks"]] == ["Short", "Long"]
    assert [t["track"]["title"] for t in by_minutes["tracks"]] == ["Long", "Short"]
    assert [(a["name"], a["streams"], a["seconds"]) for a in by_minutes["artists"]] == [("Longy", 2, 1200), ("Shorty", 5, 200)]
    assert [a["rank"] for a in by_minutes["artists"]] == [1, 2] and by_minutes["sort"] == "minutes"
    assert by_streams["totals"] == {"streams": 7, "seconds": 1400, "tracks": 2, "artists": 2, "albums": 0, "daysActive": 2}
    assert client.get("/api/stats/overview", params={"sort": "plays"}).status_code == 422


def test_live_plays_count_track_duration(login, client):
    login()
    live = track("a1111111111", title="Live", artist="X", duration=180)
    client.post("/api/history", json={"track": live, "position": 30.2})  # posted at the 30 s threshold
    st = get(client, "/api/stats/overview")
    assert st["totals"]["seconds"] == 180 and st["timeline"]["points"][-1]["seconds"] == 180


# ---------------------------------------------------------------- albums

def test_spotify_catalog_album_id_merges_into_the_yt_album(login, client):
    """Imports enriched with a `spotify:` albumId still merge into the YT album of that name; with no
    YT album, Spotify editions of one name are one row keyed on the catalog id."""
    login()
    write_cache("attr:artist:lilwayne", {"v": {"name": "Lil Wayne", "id": WAYNE}})
    yt = track("a1111111111", title="A Milli", artist="Lil Wayne", artistId=WAYNE, album="Tha Carter III",
               albumId="MPREb_c3", duration=220)
    sp = {**spotify("1", "Lollipop", "Lil Wayne", album="Tha Carter III"), "albumId": "spotify:c3"}
    ed1 = {**spotify("2", "Song A", "Someone", album="Solo Album"), "albumId": "spotify:solo1"}
    ed2 = {**spotify("3", "Song B", "Someone", album="Solo Album (Deluxe)"), "albumId": "spotify:solo2"}
    put_tracks(yt, sp, ed1, ed2)
    play(yt, at=NOW - timedelta(days=1))
    play(sp, at=NOW - timedelta(days=2), seconds=100, n=3)
    play(ed1, at=NOW - timedelta(days=3), seconds=50, n=2)
    play(ed2, at=NOW - timedelta(days=3), seconds=50)
    albums = {a["key"]: a for a in get(client, "/api/stats/overview")["albums"]}
    assert set(albums) == {"MPREb_c3", "spotify:solo1"}
    assert albums["MPREb_c3"]["streams"] == 4 and albums["MPREb_c3"]["title"] == "Tha Carter III"
    assert albums["spotify:solo1"]["streams"] == 3 and albums["spotify:solo1"]["albumId"] == "spotify:solo1"


def test_album_merges_yt_album_id_and_spotify_album_name(login, client):
    login()
    write_cache("attr:artist:lilwayne", {"v": {"name": "Lil Wayne", "id": WAYNE}})
    yt = track("a1111111111", title="A Milli", artist="Lil Wayne", artistId=WAYNE, album="Tha Carter III",
               albumId="MPREb_c3", duration=220)
    sp_same = spotify("1", "A Milli", "Lil Wayne", album="Tha Carter III (Deluxe)")  # edition words dropped
    sp_other = spotify("2", "Lollipop", "lil wayne", album="Tha Carter III")
    sp_unknown = spotify("3", "Song", "Someone", album="Solo Album")
    put_tracks(yt, sp_same, sp_other, sp_unknown)
    play(yt, at=NOW - timedelta(days=1), n=2)
    play(sp_same, at=NOW - timedelta(days=2), seconds=100, n=3)
    play(sp_other, at=NOW - timedelta(days=3), seconds=50)
    play(sp_unknown, at=NOW - timedelta(days=3), seconds=50)
    st = get(client, "/api/stats/overview")
    albums = {a["key"]: a for a in st["albums"]}
    assert set(albums) == {"MPREb_c3", "name:soloalbum|someone"}
    c3 = albums["MPREb_c3"]
    assert (c3["title"], c3["artist"], c3["artistKey"], c3["albumId"], c3["streams"]) == ("Tha Carter III", "Lil Wayne", WAYNE, "MPREb_c3", 6)
    assert c3["seconds"] == 2 * 220 + 300 + 50 and c3["artworkUrl"] == yt["artworkUrl"]
    # The same song from YT and from the Spotify import is one track row, played from YT.
    milli = next(t for t in st["tracks"] if t["track"]["title"] == "A Milli")
    assert milli["streams"] == 5 and milli["track"]["id"] == "a1111111111" and milli["albumKey"] == "MPREb_c3"
    page = get(client, "/api/stats/album/MPREb_c3")
    assert page["album"]["rank"] == 1 and page["albumCount"] == 2 and page["totals"]["streams"] == 6
    assert [(t["track"]["title"], t["streams"]) for t in page["tracks"]] == [("A Milli", 5), ("Lollipop", 1)]
    named = get(client, "/api/stats/album/" + quote("name:soloalbum|someone", safe=""))
    assert named["album"]["title"] == "Solo Album" and named["tracks"][0]["streams"] == 1
    assert client.get("/api/stats/album/MPREb_nope").status_code == 404


# ---------------------------------------------------------------- artist drill-down

def test_artist_drill_down_lists_every_track_with_counts(login, client):
    login()
    rng = random.Random(3)
    tracks = [track(f"w{i:010d}", title=f"Song {i}", artist="Lil Wayne", artistId=WAYNE, album=f"Album {i % 4}",
                    albumId=f"MPREb_{i % 4}", duration=100) for i in range(120)]
    other = track("o1111111111", title="Other", artist="Drake", artistId="UCdrake", duration=100)
    put_tracks(*tracks, other)
    expect = {}
    for t in tracks:
        n = rng.randrange(1, 6)
        expect[t["title"]] = n
        play(t, at=NOW - timedelta(days=rng.randrange(1, 25)), n=n)
    play(other, at=NOW - timedelta(days=1), n=1000)
    page = get(client, f"/api/stats/artist/{WAYNE}")
    assert page["artist"]["name"] == "Lil Wayne" and page["artist"]["rank"] == 2 and page["artistCount"] == 2
    assert {t["track"]["title"]: t["streams"] for t in page["tracks"]} == expect  # all 120, no limit
    assert [t["rank"] for t in page["tracks"]] == list(range(1, 121))
    assert page["totals"]["streams"] == sum(expect.values()) and page["totals"]["tracks"] == 120
    assert page["totals"]["seconds"] == 100 * sum(expect.values())
    streams = [t["streams"] for t in page["tracks"]]
    assert streams == sorted(streams, reverse=True)
    assert sorted(a["key"] for a in page["albums"]) == [f"MPREb_{i}" for i in range(4)]
    assert sum(a["streams"] for a in page["albums"]) == sum(expect.values())
    assert page["firstPlayed"] < page["lastPlayed"] and page["firstPlayed"].endswith("Z")
    assert sum(p["streams"] for p in page["timeline"]["points"]) == sum(expect.values())
    week = get(client, f"/api/stats/artist/{WAYNE}", days=7)  # still found, maybe fewer plays
    assert week["artist"]["name"] == "Lil Wayne" and week["totals"]["streams"] <= page["totals"]["streams"]
    assert client.get("/api/stats/artist/UCnobody").status_code == 404


def test_name_only_artist_key_and_zero_plays_in_range(login, client):
    login()
    sp = spotify("1", "Old Song", "Some Band")
    put_tracks(sp)
    play(sp, at=NOW - timedelta(days=200), seconds=120, n=2)
    key = get(client, "/api/stats/overview", days=0)["artists"][0]["key"]
    assert key == "name:someband"
    page = get(client, "/api/stats/artist/" + quote(key, safe=""), days=7)
    assert page["artist"]["rank"] == 0 and page["totals"]["streams"] == 0 and page["tracks"] == []
    assert page["firstPlayed"] is not None  # all time, so the header still says when


def test_stats_are_per_user(login, client, make_user):
    login("alice")
    a = track("a1111111111", title="A", artist="X")
    put_tracks(a)
    make_user("bob")
    play(a, at=NOW - timedelta(days=1), user="bob", n=4)
    play(a, at=NOW - timedelta(days=1), user="alice")
    assert get(client, "/api/stats/overview")["totals"]["streams"] == 1


# ---------------------------------------------------------------- genres

def test_genre_aggregation_from_cached_genres(login, client, monkeypatch):
    login()
    keef = track("k1111111111", title="Love Sosa", artist="Chief Keef", artistId="UCkeef", duration=100)
    wayne = track("w1111111111", title="A Milli", artist="Lil Wayne", artistId=WAYNE, duration=100)
    adele = track("d1111111111", title="Hello", artist="Adele", artistId="UCadele", duration=100)
    put_tracks(keef, wayne, adele)
    play(keef, at=NOW - timedelta(days=1), n=3)
    play(wayne, at=NOW - timedelta(days=1), n=2)
    play(adele, at=NOW - timedelta(days=1), n=4)
    write_cache(genres.cache_key("Chief Keef"), {"v": ["drill", "hip hop"]})
    write_cache(genres.cache_key("Lil Wayne"), {"v": ["hip hop"]})
    scheduled: list[list[str]] = []
    monkeypatch.setattr(genres, "schedule", lambda names: (scheduled.append(list(names)), {sa.norm(n) for n in names})[1])
    st = get(client, "/api/stats/overview")
    assert [(g["genre"], g["streams"], g["artistCount"]) for g in st["genres"]] == [("hip hop", 5, 2), ("drill", 3, 1)]
    assert st["genres"][0]["artists"] == ["Chief Keef", "Lil Wayne"]
    assert scheduled == [["Adele"]] and st["genresPartial"] is True  # Adele is being looked up
    assert next(a for a in st["artists"] if a["name"] == "Chief Keef")["genres"] == ["drill", "hip hop"]
    page = get(client, "/api/stats/genre/" + quote("hip hop"))
    assert [(a["name"], a["streams"]) for a in page["artists"]] == [("Chief Keef", 3), ("Lil Wayne", 2)]
    assert [t["track"]["title"] for t in page["tracks"]] == ["Love Sosa", "A Milli"]
    assert page["genre"]["rank"] == 1 and page["totals"]["streams"] == 5
    assert sum(p["streams"] for p in page["timeline"]["points"]) == 5
    write_cache(genres.cache_key("Adele"), {"v": []})  # looked up: no genres
    assert get(client, "/api/stats/overview")["genresPartial"] is False
    assert get(client, "/api/stats/genre/polka")["artists"] == []


def test_pick_genres_prefers_votes_and_keeps_three():
    artist = {"genres": [{"name": "Hip Hop", "count": 9}, {"name": "trap", "count": 4}, {"name": "pop rap", "count": 4},
                         {"name": "drill", "count": 2}, {"name": "zero", "count": 0}],
              "tags": [{"name": "seen live", "count": 20}]}
    assert genres.pick_genres(artist) == ["hip hop", "pop rap", "trap"]
    assert genres.pick_genres({}) == []


def test_genre_worker_caches_results_and_misses(client, monkeypatch):
    looked: list[str] = []

    async def lookup(_client, name):
        looked.append(name)
        return ["hip hop"] if name == "Chief Keef" else []

    monkeypatch.undo()  # the real schedule(), not the conftest stub
    monkeypatch.setattr(genres, "_lookup", lookup)

    async def run():
        pending = genres.schedule(["Chief Keef", "Nobody", "Chief Keef", ""])
        assert pending == {"chiefkeef", "nobody"}
        await genres._worker
        return pending

    asyncio.run(run())
    assert looked == ["Chief Keef", "Nobody"]
    assert genres.cached(["Chief Keef", "Nobody", "Unknown"]) == {"chiefkeef": ["hip hop"], "nobody": [], "unknown": None}


# ---------------------------------------------------------------- speed

def test_performance_100k_rows_all_endpoints(login, client):
    login()
    rng = random.Random(5)
    user = uid()
    artists = [(f"Artist {i}", f"UCa{i:05d}") for i in range(2000)]
    tracks = []
    for i in range(12000):
        name, aid = rng.choice(artists)
        sp = i % 2 == 0
        tid = f"spotify:{i:012d}" if sp else f"v{i:010d}"
        tracks.append({**track(tid if not sp else "x", title=f"Song {i}", artist=name, album=f"Album {i % 3000}",
                               source="spotify" if sp else "ytmusic", artistId=None if sp else aid,
                               albumId=None if sp else f"MPREb_{i % 3000}", duration=180), "id": tid, "videoId": tid})
    start = NOW - timedelta(days=3000)
    rows = []
    for i in range(100_000):
        t = rng.choice(tracks)
        at = (start + timedelta(seconds=i * 2500)).strftime("%Y-%m-%d %H:%M:%S.%f")
        rows.append((user, t["id"], at, 150.0 if t["source"] == "spotify" else None, "spotify_import" if t["source"] == "spotify" else None))
    with db.get_engine().begin() as conn:
        conn.exec_driver_sql("INSERT INTO tracks (id, data, updated_at) VALUES (?, ?, '2025-01-01')",
                             [(t["id"], json.dumps(t)) for t in tracks])
        conn.exec_driver_sql("INSERT INTO history (user_id, track_id, played_at, seconds, source) VALUES (?, ?, ?, ?, ?)", rows)
    timings = {}
    for label, path, q in [("overview all", "/api/stats/overview", {"days": 0}),
                           ("overview all tz", "/api/stats/overview", {"days": 0, "tz": -300}),  # what the client sends
                           ("overview 1y", "/api/stats/overview", {"days": 365, "sort": "minutes", "tz": 60}),
                           ("artist", "/api/stats/artist/UCa00007", {"days": 0, "tz": -300}),
                           ("album", "/api/stats/album/MPREb_7", {"days": 0, "tz": -300})]:
        t0 = time.perf_counter()
        body = get(client, path, **q)
        timings[label] = time.perf_counter() - t0
        assert body["totals"]["streams"] > 0
    print("stats timings", {k: round(v, 3) for k, v in timings.items()})
    assert max(timings.values()) < 1.5, timings
    assert timings["overview all"] < 1.0 and timings["overview all tz"] < 1.0, timings
