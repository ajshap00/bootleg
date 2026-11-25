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
    def __init__(self, fail: bool = False, radio: dict[str, list[s.Track]] | None = None):
        self.calls: list[str] = []
        self.fail = fail
        self.radio = RADIO if radio is None else radio

    async def __call__(self, video_id: str, limit: int = 25):
        self.calls.append(video_id)
        if self.fail:
            raise RuntimeError("YouTube down")
        return self.radio.get(video_id, [])


def test_cold_start_is_empty_and_starts_nothing(login, client, monkeypatch):
    login()
    started: list[int] = []
    monkeypatch.setattr(home, "_start_for_you", started.append)
    r = client.get("/api/home/for-you").json()
    assert r == {"tracks": [], "mixes": [], "albums": [], "artists": [], "pending": False, "updatedAt": None}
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
    assert r == {"tracks": [], "mixes": [], "albums": [], "artists": [], "pending": True, "updatedAt": None}
    assert not radio.calls  # the request never waits on YouTube

    asyncio.run(home.refresh_for_you(user))
    assert sorted(radio.calls) == ["adelelove11", "kanyeheart1"]  # one seed per artist; imports have no video id
    r = client.get("/api/home/for-you").json()
    assert r["pending"] is False and r["updatedAt"]
    ids = [t["id"] for t in r["tracks"]]
    assert [m["id"] for m in r["mixes"]] == ["for-you"] and r["mixes"][0]["tracks"] == r["tracks"]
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


def set_genres(**by_artist: list[str]) -> None:
    from app import genres

    for name, gs in by_artist.items():
        write_cache(genres.cache_key(name.replace("_", " ")), {"v": gs})


def genre_library():
    """Kanye (most played) seeds the main mix; Kanye, Bea and Cee share hip hop; Bea and Cee also
    trap; Adele (liked) and Frank pop."""
    kanye = track("kanyeheart1", title="Heartless", artist="Kanye West", artistId=KANYE, album="808s")
    bea = track("beaseed0001", title="Bee Song", artist="Bea", artistId="UCbea0000000000000000000", album="B")
    cee = track("ceeseed0001", title="Cee Song", artist="Cee", artistId="UCcee0000000000000000000", album="C")
    frank = track("frankseed01", title="Frank Song", artist="Frank", artistId="UCfrankx00000000000000000", album="F")
    adele = track("adelelove11", title="Love Song", artist="Adele", artistId="UCadele000000000000000000", album="25")
    put(kanye, bea, cee, frank, adele)
    play(kanye, n=9, at=RECENT)
    play(bea, n=5, at=RECENT)
    play(cee, n=4, at=RECENT)
    play(frank, n=3, at=RECENT)
    like(adele)
    set_genres(Kanye_West=["hip hop"], Bea=["hip hop", "trap"], Cee=["hip hop", "trap"], Frank=["pop"], Adele=["pop"])


def gsong(i: int, part: str) -> s.Track:
    return song(f"v_g{i}{part}0000000"[:11], f"G{i} {part}", f"Gee {i}", f"UCgee{i:020d}")


GENRE_RADIO = {
    "kanyeheart1": [song(f"v_main{i:06d}", f"Main {i}", f"Main Artist {i}", f"UCmain{i:019d}") for i in range(4)]
    + [gsong(1, "a")],  # also on Bea's radio: shown in the main mix only
    "beaseed0001": [gsong(i, p) for i in range(1, 7) for p in "ab"],
    "ceeseed0001": [gsong(2, "a"), gsong(3, "a")],
    "adelelove11": [song(f"v_pop{i:07d}", f"Pop {i}", f"Popper {i}", f"UCpop{i:020d}") for i in range(3)],
}


def test_genre_mixes_from_genre_seeds(login, client, monkeypatch):
    login()
    genre_library()
    monkeypatch.setattr(home, "FY_SEEDS", 1)  # main mix seeds from Kanye only
    radio = Radio(radio=GENRE_RADIO)
    monkeypatch.setattr(home.yt, "related", radio)
    asyncio.run(home.refresh_for_you(uid()))
    # Each seed's radio read once, though Kanye seeds the main mix and hip hop, Bea / Cee hip hop and trap.
    assert sorted(radio.calls) == sorted(["kanyeheart1", "beaseed0001", "ceeseed0001", "adelelove11", "frankseed01"])
    data = home._read_key(home._fy_key(uid()))[0]
    assert [m["id"] for m in data["mixes"]] == ["genre:hip-hop", "genre:trap", "genre:pop"]

    r = client.get("/api/home/for-you").json()
    assert r["tracks"] == r["mixes"][0]["tracks"]
    main = [t["id"] for t in r["tracks"]]
    assert main == [f"v_main{i:06d}" for i in range(4)] + [gsong(1, "a").id]
    # Trap (same songs as hip hop, all shown already) and pop (3 songs) are left out.
    assert [(m["id"], m["genre"]) for m in r["mixes"]] == [("for-you", None), ("genre:hip-hop", "hip hop")]
    hip = [t["id"] for t in r["mixes"][1]["tracks"]]
    assert len(hip) == 11 and gsong(1, "a").id not in hip and gsong(1, "b").id in hip
    every = [t["id"] for m in r["mixes"] for t in m["tracks"]]
    assert len(every) == len(set(every))  # no song in two mixes


def test_genre_with_one_seed_is_skipped(login, monkeypatch):
    login()
    genre_library()
    set_genres(Frank=["folk"])  # pop now has one seed (Adele)
    _seeds, genre_seeds, _mine = home._seeds(uid(), ["hip hop", "pop", "folk", "trap"])
    assert [(g, [v for v, _a in gs]) for g, gs in genre_seeds] == [
        ("hip hop", ["kanyeheart1", "beaseed0001", "ceeseed0001"]), ("trap", ["beaseed0001", "ceeseed0001"])]


def alb(vid: str, title: str, artist: str, album: str, album_id: str) -> s.Track:
    return s.Track(id=vid, video_id=vid, source="ytmusic", title=title, original_title=title, artist=artist,
                   artist_id=None, album=album, album_id=album_id, duration=200, artwork_url=f"https://x/{vid}.jpg")


def test_recommended_albums(login, client, monkeypatch):
    login()
    kanye = track("kanyeheart1", title="Heartless", artist="Kanye West", artistId=KANYE, album="808s")
    known = track("knownsong01", title="Known", artist="Old Band", album="Played LP", albumId="MPREplayed")
    imp = spotify_import("oth", "Elsewhere", "Zed")
    imp["album"] = "Other LP"
    put(kanye, known, imp)
    play(kanye, n=5, at=RECENT)
    play(known, at=RECENT)
    play(imp, at=RECENT)
    radio = {"kanyeheart1": [
        alb("v_big000001", "Big 1", "Biggie", "Big LP", "MPREbig"),
        alb("v_big000002", "Big 2", "Biggie", "Big LP", "MPREbig"),
        alb("v_big000003", "Big 3", "Biggie", "Big LP", "MPREbig"),
        alb("v_duo000001", "Duo 1", "Duo", "Duo LP", "MPREduo"),
        alb("v_duo000002", "Duo 2 (feat. X)", "Duo", "Duo LP", "MPREduo"),
        alb("v_duo000003", "Duo 2", "Duo", "Duo LP", "MPREduo"),  # same song as Duo 2: still 2 songs
        alb("v_played001", "New On Played", "Old Band", "Played LP", "MPREplayed"),  # album streamed
        alb("v_other0001", "Other 1", "Zed", "Other LP", "MPREother"),  # streamed as an import (by name)
        alb("v_other0002", "Other 2", "Zed", "Other LP", "MPREother"),
        alb("v_heard0001", "Heartless", "Kanye West", "Kanye Mix", "MPREheard"),  # a streamed song on it
        alb("v_single001", "Hit Single", "Solo", "Hit Single", "MPREsingle"),  # a single
        alb("v_solo00001", "Solo Cut", "Solo", "Solo LP", "MPREsolo"),  # one song: fills the list
    ]}
    monkeypatch.setattr(home.yt, "related", Radio(radio=radio))
    asyncio.run(home.refresh_for_you(uid()))
    r = client.get("/api/home/for-you").json()
    assert [a["albumId"] for a in r["albums"]] == ["MPREbig", "MPREduo", "MPREsolo"]
    assert r["albums"][0] == {"albumId": "MPREbig", "title": "Big LP", "artist": "Biggie", "artistId": None,
                              "artworkUrl": r["albums"][0]["artworkUrl"], "because": "Kanye West"}
    assert r["albums"][0]["artworkUrl"]

    # Read-time filter: streaming a song from Big LP drops it without a refresh.
    heard = track("bigheard001", title="Big 9", artist="Biggie", album="Big LP", albumId="MPREbig")
    put(heard)
    play(heard, at=RECENT)
    assert [a["albumId"] for a in client.get("/api/home/for-you").json()["albums"]] == ["MPREduo", "MPREsolo"]


def test_old_cache_shape_is_served_and_refreshed(login, client, monkeypatch):
    login()
    library()
    user = uid()
    old = song("v_cudi00001", "Day 'n' Nite", "Kid Cudi", CUDI)
    write_cache(home._fy_key(user), {"tracks": [{"track": old.model_dump(mode="json", by_alias=True), "because": "Kanye West"}],
                                     "artists": [], "complete": True, "seeds": 2})
    started: list[int] = []
    monkeypatch.setattr(home, "_start_for_you", started.append)
    r = client.get("/api/home/for-you").json()
    assert [t["id"] for t in r["tracks"]] == ["v_cudi00001"]
    assert [m["id"] for m in r["mixes"]] == ["for-you"] and r["mixes"][0]["tracks"] == r["tracks"]
    assert r["albums"] == [] and r["pending"] is True and started == [user]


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
