"""Home: for you (YouTube Music radio mocked, background refresh) and dive in (DB only)."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session

from app import db
from app import schemas as s
from app.external_cache import write_cache
from app.models import ExternalCache
from app.routers import home
from conftest import track
from test_taste import NOW, like, play, put, uid

KANYE = "UCkanye000000000000000000"
RECENT = NOW - timedelta(days=2)


@pytest.fixture(autouse=True)
def _clean_state():
    home._fy_failed_at.clear()
    home._fy_tasks.clear()
    yield
    home._fy_failed_at.clear()
    home._fy_tasks.clear()


def song(vid: str, title: str, artist: str, artist_id: str | None, album: str | None = "LP", **extra) -> s.Track:
    return s.Track(id=vid, video_id=vid, source=extra.pop("source", "ytmusic"), title=title, original_title=title,
                   artist=artist, artist_id=artist_id, album=album, album_id=f"MPRE{vid}" if album else None,
                   duration=200, **extra)


def spotify_import(key: str, title: str, artist: str) -> dict:
    tid = f"spotify:h:{key}"
    return track(tid, title=title, artist=artist, source="spotify", videoId=tid, artworkUrl=None)


CUDI = "UCcudi0000000000000000000"
TRAVIS = "UCtravis000000000000000000"

RADIO = {
    # Kanye seed
    "kanyeheart1": [
        song("v_runaway01", "Runaway (feat. Pusha T)", "Kanye West, Pusha T", KANYE),  # played as a Spotify import
        song("v_pinkwhite", "Pink + White", "Frank Ocean", "UCfrank000000000000000000"),  # played, name-only import
        song("v_cudi00001", "Day 'n' Nite", "Kid Cudi", CUDI),
        song("v_cudi00002", "Pursuit of Happiness", "Kid Cudi", CUDI),
        song("v_cudi00003", "Mr. Rager", "Kid Cudi", CUDI),
        song("v_heartlive", "Heartless (Live)", "Kanye West", KANYE),  # live take
        song("v_video0001", "Some Video", "Kid Cudi", CUDI, source="youtube"),  # not a song
        song("v_noalbum01", "Loose", "Kid Cudi", CUDI, album=None),  # not a song
        song("v_lovesong2", "Love Song", "Adele", "UCadele000000000000000000"),  # liked under another id
    ],
    # Adele seed
    "adelelove11": [
        song("v_travis001", "Goosebumps", "Travis Scott", TRAVIS),
        song("v_cudi00001", "Day 'n' Nite", "Kid Cudi", CUDI),
    ],
}


def library():
    login_tracks = [
        track("kanyeheart1", title="Heartless", artist="Kanye West", artistId=KANYE, album="808s"),
        spotify_import("run", "Runaway", "Kanye West"),
        spotify_import("pink", "Pink + White", "Frank Ocean"),
    ]
    put(*login_tracks)
    play(login_tracks[0], n=5, at=RECENT)
    play(login_tracks[1], n=2, at=RECENT)
    play(login_tracks[2], n=1, at=RECENT)
    loved = track("adelelove11", title="Love Song", artist="Adele", artistId="UCadele000000000000000000", album="25")
    put(loved)
    like(loved)


class Radio:
    def __init__(self, fail: bool = False):
        self.calls: list[str] = []
        self.fail = fail

    async def __call__(self, video_id: str, limit: int = 25):
        self.calls.append(video_id)
        if self.fail:
            raise RuntimeError("YouTube down")
        return RADIO.get(video_id, [])


def test_cold_start_is_empty_and_starts_nothing(login, client, monkeypatch):
    login()
    started: list[int] = []
    monkeypatch.setattr(home, "_start_for_you", started.append)
    r = client.get("/api/home/for-you").json()
    assert r == {"tracks": [], "artists": [], "pending": False, "updatedAt": None}
    assert not started


def test_for_you_refresh_filters_by_song_identity_and_caps_artists(login, client, monkeypatch):
    login()
    library()
    user = uid()
    radio = Radio()
    monkeypatch.setattr(home.yt, "related", radio)

    async def noop(_u):
        return None

    with monkeypatch.context() as m:
        m.setattr(home, "refresh_for_you", noop)
        r = client.get("/api/home/for-you").json()
    assert r == {"tracks": [], "artists": [], "pending": True, "updatedAt": None}
    assert not radio.calls  # the request never waits on YouTube

    asyncio.run(home.refresh_for_you(user))
    assert sorted(radio.calls) == ["adelelove11", "kanyeheart1"]  # one seed per artist; imports have no video id
    r = client.get("/api/home/for-you").json()
    assert r["pending"] is False and r["updatedAt"]
    ids = [t["id"] for t in r["tracks"]]
    # Day 'n' Nite came from two seeds: first. Kid Cudi capped at 2. Played / liked songs (other ids),
    # live takes, videos and album-less uploads dropped.
    assert ids == ["v_cudi00001", "v_travis001", "v_cudi00002"]
    names = {a["name"]: a for a in r["artists"]}
    assert set(names) == {"Kid Cudi", "Travis Scott"}
    assert names["Kid Cudi"] == {"name": "Kid Cudi", "artistId": CUDI, "artworkUrl": None, "because": "Kanye West"}
    assert names["Travis Scott"]["because"] == "Adele"
    assert [a["name"] for a in r["artists"]][0] == "Kid Cudi"  # most songs first

    # Read-time filter: playing a candidate under another id removes it on the next request (no refresh).
    other = track("zz_daynite", title="Day 'n' Nite (feat. Someone)", artist="Kid Cudi", artistId=CUDI, album="Man")
    put(other)
    play(other, at=RECENT)
    r = client.get("/api/home/for-you").json()
    assert [t["id"] for t in r["tracks"]] == ["v_travis001", "v_cudi00002", "v_cudi00003"]
    assert "Kid Cudi" not in {a["name"] for a in r["artists"]}  # now a played artist
    assert r["pending"] is False


def test_failed_refresh_keeps_cache_and_cools_down(login, client, monkeypatch):
    login()
    library()
    user = uid()
    monkeypatch.setattr(home.yt, "related", Radio())
    asyncio.run(home.refresh_for_you(user))
    before = home._read_key(home._fy_key(user))
    with Session(db.get_engine()) as s_:
        row = s_.get(ExternalCache, home._fy_key(user))
        row.fetched_at = datetime.now(timezone.utc) - timedelta(days=1)
        s_.add(row)
        s_.commit()

    monkeypatch.setattr(home.yt, "related", Radio(fail=True))
    asyncio.run(home.refresh_for_you(user))
    after = home._read_key(home._fy_key(user))
    assert after is not None and after[0] == before[0]  # old pool kept
    assert user in home._fy_failed_at

    started: list[int] = []
    monkeypatch.setattr(home, "_start_for_you", started.append)
    r = client.get("/api/home/for-you").json()
    assert r["pending"] is False and len(r["tracks"]) == 3 and not started
    home._fy_failed_at[user] -= home.FAIL_COOLDOWN + 1
    assert client.get("/api/home/for-you").json()["pending"] is True and started == [user]


def test_history_without_usable_seed_caches_empty(login, client, monkeypatch):
    login()
    only = spotify_import("solo", "Solo", "Frank Ocean")
    put(only)
    play(only, at=RECENT, n=3)
    radio = Radio()
    monkeypatch.setattr(home.yt, "related", radio)
    asyncio.run(home.refresh_for_you(uid()))
    assert not radio.calls
    r = client.get("/api/home/for-you").json()
    assert r["tracks"] == [] and r["pending"] is False and r["updatedAt"]


def test_seed_from_cached_import_match(login, client, monkeypatch):
    """A Spotify import seeds with the YouTube id its cached resolve answer names (no search)."""
    from app import spotify_match as sm

    login()
    imp = spotify_import("hrt", "Heartless", "Kanye West")
    put(imp)
    play(imp, at=RECENT, n=4)
    match = song("kanyeheart1", "Heartless", "Kanye West", KANYE, album="808s")
    write_cache(sm.cache_key(sm.CsvRow("Heartless", "Kanye West", None, None), "full"), {
        "match": match.model_dump(mode="json"), "confidence": 0.99, "alternatives": []})
    radio = Radio()
    monkeypatch.setattr(home.yt, "related", radio)
    asyncio.run(home.refresh_for_you(uid()))
    assert radio.calls == ["kanyeheart1"]


# ---------------------------------------------------------------- dive in

SP_SHORT = "A" * 22
SP_LONG = "B" * 22


def test_dive_in_thresholds(login, client):
    login()
    heavy = [track(f"heavy{i:06d}", title=f"Hit {i}", artist=f"Big {i}", artistId=f"UCbig{i:021d}") for i in range(10)]
    put(*heavy)
    for t in heavy:
        play(t, n=20, at=RECENT)
    # Album A: one song, played under two ids (one song) -> in, track count unknown.
    a1 = track("albuma0001", title="Opener", artist="Xavier", artistId="UCx00000000000000000000000", album="Alpha", albumId="MPREalpha")
    a1b = track("albuma0002", title="Opener (feat. Guest)", artist="Xavier", artistId="UCx00000000000000000000000", album="Alpha", albumId="MPREalpha")
    # Album B: three songs -> already explored.
    b = [track(f"albumb000{i}", title=f"B{i}", artist="Bea", artistId="UCbea0000000000000000000", album="Beta", albumId="MPREbeta") for i in range(3)]
    # Spotify albums with known track counts: 3 tracks (1 played: too few left) and 10 tracks (2 played).
    c = track("albumc0001", title="C1", artist="Cee", artistId="UCcee0000000000000000000", album="Gamma", albumId=f"spotify:{SP_SHORT}")
    d = [track(f"albumd000{i}", title=f"D{i}", artist="Dee", artistId="UCdee0000000000000000000", album="Delta", albumId=f"spotify:{SP_LONG}") for i in range(2)]
    write_cache(f"spcat:album:{SP_SHORT}", {"v": {"album": {}, "tracks": [{"id": i} for i in range(3)]}})
    write_cache(f"spcat:album:{SP_LONG}", {"v": {"album": {}, "tracks": [{"id": i} for i in range(10)]}})
    # Artists: Wanda 5 streams on 4 songs (too many songs), Zed 2 streams (too few).
    w = [track(f"wanda0000{i}", title=f"W{i}", artist="Wanda", artistId="UCwanda00000000000000000") for i in range(4)]
    z = track("zed0000001", title="Z", artist="Zed", artistId="UCzed0000000000000000000")
    put(a1, a1b, *b, c, *d, *w, z)
    play(a1, n=3, at=RECENT)
    play(a1b, n=2, at=RECENT)
    for t in b:
        play(t, n=2, at=RECENT)
    play(c, n=4, at=RECENT)
    play(d[0], n=3, at=RECENT)
    play(d[1], n=3, at=RECENT)
    for t in w:
        play(t, n=2, at=RECENT)
    play(z, n=2, at=RECENT)

    r = client.get("/api/home/dive-in").json()
    albums = {a["albumId"]: a for a in r["albums"]}
    assert list(albums) == [f"spotify:{SP_LONG}", "MPREalpha"]  # most streams first
    assert albums["MPREalpha"] == {
        "key": "MPREalpha", "title": "Alpha", "artist": "Xavier", "albumId": "MPREalpha",
        "artworkUrl": albums["MPREalpha"]["artworkUrl"], "playedTracks": 1, "trackCount": None}
    assert albums[f"spotify:{SP_LONG}"]["playedTracks"] == 2 and albums[f"spotify:{SP_LONG}"]["trackCount"] == 10

    artists = {a["name"]: a for a in r["artists"]}
    assert not any(n.startswith("Big ") for n in artists)  # top 10 artists skipped
    assert {"Xavier", "Bea", "Cee", "Dee"} <= set(artists)
    assert "Wanda" not in artists and "Zed" not in artists
    assert artists["Xavier"]["playedTracks"] == 1 and artists["Xavier"]["streams"] == 5
    assert [a["name"] for a in r["artists"]][:2] == ["Bea", "Dee"]  # 6 streams each, then by name
