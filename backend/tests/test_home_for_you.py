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


class Artists:
    """Stands in for `home._fetch_artist`: {artist id: {"songs": [Track], "related": [(id, name)]}}."""

    def __init__(self, pages: dict[str, dict] | None = None):
        self.calls: list[str] = []
        self.pages = pages or {}

    async def __call__(self, browse_id: str):
        self.calls.append(browse_id)
        page = self.pages.get(browse_id)
        if page is None:
            return None
        return {"songs": [t.model_dump(mode="json", by_alias=True) for t in page.get("songs", [])],
                "related": [{"browseId": i, "name": n} for i, n in page.get("related", [])]}


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch):
    home._fy_failed_at.clear()
    home._fy_tasks.clear()
    monkeypatch.setattr(home, "_fetch_artist", Artists())  # never YouTube
    monkeypatch.setattr(home, "FY_ROTATE", False)  # familiar songs in score order
    yield
    home._fy_failed_at.clear()
    home._fy_tasks.clear()


def song(vid: str, title: str, artist: str, artist_id: str | None, album: str | None = "LP", **extra) -> s.Track:
    return s.Track(id=vid, video_id=vid, source=extra.pop("source", "ytmusic"), title=title, original_title=title,
                   artist=artist, artist_id=artist_id, album=album, album_id=f"MPRE{vid}" if album else None,
                   duration=extra.pop("duration", 200), **extra)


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


def test_for_you_blends_familiar_and_explore(login, client, monkeypatch):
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
    # Every radio song is in For You, so there is no New for You.
    assert [(m["id"], m["kind"]) for m in r["mixes"]] == [("for-you", "for_you")]
    assert r["mixes"][0]["tracks"] == r["tracks"]
    # Familiar (most streamed first, the liked-only song last) alternating with explore (radio: Day 'n'
    # Nite came from two seeds, first). Played / liked songs under other ids, live takes, videos and
    # album-less uploads are not explore songs; Kid Cudi capped at FY_BLEND_PER_ARTIST.
    assert [t["id"] for t in r["tracks"]] == [
        "kanyeheart1", "v_cudi00001", "spotify:h:run", "v_travis001", "spotify:h:pink", "v_cudi00002",
        "adelelove11", "v_cudi00003"]
    tags = [e["tag"] for e in home._read_key(home._fy_key(user))[0]["mixes"][0]["tracks"]]
    assert tags == ["familiar", "explore"] * 4
    names = {a["name"]: a for a in r["artists"]}
    assert set(names) == {"Kid Cudi", "Travis Scott"}
    assert names["Kid Cudi"] == {"name": "Kid Cudi", "artistId": CUDI, "artworkUrl": None, "because": "Kanye West"}
    assert names["Travis Scott"]["because"] == "Adele"

    # Playing an explore song under another id keeps it in the blend (it is familiar now).
    before = r["tracks"]
    other = track("zz_daynite", title="Day 'n' Nite (feat. Someone)", artist="Kid Cudi", artistId=CUDI, album="Man")
    put(other)
    play(other, at=RECENT)
    r = client.get("/api/home/for-you").json()
    assert r["tracks"] == before
    assert "Kid Cudi" not in {a["name"] for a in r["artists"]}  # now a played artist
    assert r["pending"] is False


def test_new_for_you_is_strictly_unplayed(login, client, monkeypatch):
    login()
    library()
    monkeypatch.setattr(home, "FY_BLEND", 4)  # For You takes 2 explore songs, New for You the rest
    radio = {**RADIO, "adelelove11": [*RADIO["adelelove11"], song("v_cudi00004", "Soundtrack 2 My Life", "Kid Cudi", CUDI),
                                      song("v_skit00001", "Skit", "Zed", "UCzed0000000000000000000"),
                                      song("v_intlude01", "Night (Interlude)", "Zed", "UCzed0000000000000000000")]}
    monkeypatch.setattr(home.yt, "related", Radio(radio=radio))
    asyncio.run(home.refresh_for_you(uid()))
    r = client.get("/api/home/for-you").json()
    assert [(m["id"], m["kind"], m["genre"]) for m in r["mixes"]] == [
        ("for-you", "for_you", None), ("new-for-you", "new_for_you", None)]
    assert [t["id"] for t in r["tracks"]] == ["kanyeheart1", "v_cudi00001", "spotify:h:run", "v_travis001"]
    # Kid Cudi capped at FY_PER_ARTIST; filler (skits, interludes) never picked.
    new = [t["id"] for t in r["mixes"][1]["tracks"]]
    assert new == ["v_cudi00004", "v_cudi00002"]

    # A New for You song played under another id leaves it on the next request (no refresh).
    other = track("zz_pursuit", title="Pursuit of Happiness (feat. MGMT)", artist="Kid Cudi", artistId=CUDI, album="Man")
    put(other)
    play(other, at=RECENT)
    r = client.get("/api/home/for-you").json()
    assert [t["id"] for t in r["mixes"][1]["tracks"]] == ["v_cudi00004", "v_cudi00003"]
    every = [t["id"] for m in r["mixes"] for t in m["tracks"]]
    assert len(every) == len(set(every))


def test_explore_from_artist_top_songs_and_related(login, client, monkeypatch):
    login()
    library()
    rel = "UCrel00000000000000000000"
    artists = Artists({
        KANYE: {"songs": [
            song("kanyeheart2", "Heartless", "Kanye West", KANYE),  # played (another id): not explore
            song("v_guest0001", "Guest Hit", "Big Star, Kanye West", "UCbig00000000000000000000"),  # a guest verse
            song("v_medley001", "Medley", "Kanye West", KANYE, duration=900),  # too long for a song
            song("v_stronger1", "Stronger", "Kanye West", KANYE),
        ], "related": [(rel, "Rel Artist")]},
        rel: {"songs": [song("v_relhit001", "Rel Hit", "Rel Artist", rel)]},
    })
    monkeypatch.setattr(home, "_fetch_artist", artists)
    monkeypatch.setattr(home.yt, "related", Radio())
    asyncio.run(home.refresh_for_you(uid()))
    assert set(artists.calls) == {KANYE, "UCadele000000000000000000", rel}
    r = client.get("/api/home/for-you").json()
    # Two artist top songs to one radio song; Kanye capped at 3 (two familiar, one explore).
    assert [t["id"] for t in r["tracks"]] == [
        "kanyeheart1", "v_stronger1", "spotify:h:run", "v_relhit001", "spotify:h:pink", "v_cudi00001",
        "adelelove11", "v_travis001", "v_cudi00002", "v_cudi00003"]

    # The next refresh reads Kanye's page from the cache.
    artists.calls.clear()
    asyncio.run(home.refresh_for_you(uid()))
    assert KANYE not in artists.calls and rel not in artists.calls


def test_rotation_is_seeded_and_keeps_the_rest(monkeypatch):
    import random

    monkeypatch.setattr(home, "FY_ROTATE", True)
    fams = [home._Fam(f"a{i}|s", song(f"rot{i:08d}", f"S{i}", f"A{i}", None), f"a{i}", f"A{i}", None, 20 - i * 0.1)
            for i in range(30)]
    one = home._rotated(fams, 5, random.Random("1:2026-11-26"))
    assert one == home._rotated(fams, 5, random.Random("1:2026-11-26"))  # same day, same order
    assert sorted(f.song for f in one[:10]) == sorted(f.song for f in fams[:10]) and one[:10] != fams[:10]
    assert one[10:] == fams[10:]  # beyond 2x the size: score order
    other = [home._rotated(fams, 5, random.Random(f"1:day{d}"))[:10] for d in range(5)]
    assert any(o != one[:10] for o in other)


def test_blend_alternates_and_caps_artists(login):
    login()
    from sqlmodel import Session as S

    with S(db.get_engine()) as session:
        mine = home._mine(session, uid())
    fams = [home._Fam(f"a|f{i}", song(f"fam{i:08d}", f"F{i}", "A", "UCa000000000000000000000"), "A", "A", None, 10 - i)
            for i in range(5)]
    fams += [home._Fam(f"b|f{i}", song(f"fbm{i:08d}", f"B{i}", "B", "UCb000000000000000000000"), "B", "B", None, 1)
             for i in range(3)]
    explore = [song(f"exp{i:08d}", f"E{i}", f"E{i}", f"UCe{i:021d}") for i in range(2)]
    out = home._blend(fams, explore, 30, mine)
    titles = [(e["tag"][0], e["track"]["title"]) for e in out]
    # A capped at 3; explore runs out after two, familiar fills the rest.
    assert titles == [("f", "F0"), ("e", "E0"), ("f", "F1"), ("e", "E1"), ("f", "F2"), ("f", "B0"), ("f", "B1"), ("f", "B2")]
    assert len(home._blend(fams, explore, 4, mine)) == 4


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
    assert r["pending"] is False and len(r["tracks"]) == 8 and not started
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
    # No radio, no artist page: For You is the familiar song alone.
    assert [t["id"] for t in r["tracks"]] == ["spotify:h:solo"] and r["pending"] is False and r["updatedAt"]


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


def test_genre_mixes_blend_genre_songs(login, client, monkeypatch):
    login()
    genre_library()
    monkeypatch.setattr(home, "FY_SEEDS", 1)  # main mix seeds from Kanye only
    monkeypatch.setattr(home, "FY_GENRE_MIN_FAMILIAR", 2)
    monkeypatch.setattr(home, "FY_MIX_MIN", 4)
    radio = Radio(radio=GENRE_RADIO)
    monkeypatch.setattr(home.yt, "related", radio)
    asyncio.run(home.refresh_for_you(uid()))
    # Each seed's radio read once, though Kanye seeds the main mix and hip hop, Bea / Cee hip hop and trap.
    assert sorted(radio.calls) == sorted(["kanyeheart1", "beaseed0001", "ceeseed0001", "adelelove11", "frankseed01"])

    r = client.get("/api/home/for-you").json()
    assert r["tracks"] == r["mixes"][0]["tracks"]
    main = [t["id"] for t in r["tracks"]]
    assert main == ["kanyeheart1", "v_main000000", "beaseed0001", "v_main000001", "ceeseed0001", "v_main000002",
                    "frankseed01", "v_main000003", "adelelove11", gsong(1, "a").id]
    # Trap has its two familiar songs only (its radio songs are all in hip hop): left out.
    assert [(m["id"], m["kind"], m["genre"]) for m in r["mixes"]] == [
        ("for-you", "for_you", None), ("genre:hip-hop", "genre", "hip hop"), ("genre:pop", "genre", "pop")]
    hip = [t["id"] for t in r["mixes"][1]["tracks"]]
    # Its familiar songs are the hip hop artists' (overlap with For You allowed), then its explore songs.
    assert hip[:5] == ["kanyeheart1", gsong(2, "a").id, "beaseed0001", gsong(3, "a").id, "ceeseed0001"]
    assert gsong(1, "a").id not in hip and gsong(1, "b").id in hip
    assert [t["id"] for t in r["mixes"][2]["tracks"]] == ["frankseed01", "v_pop0000000", "adelelove11", "v_pop0000001", "v_pop0000002"]
    explore = [t["id"] for m in r["mixes"] for t in m["tracks"] if not t["id"].endswith(("seed0001", "seed01", "heart1", "love11"))]
    assert len(explore) == len(set(explore))  # no explore song in two mixes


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
    assert [(m["id"], m["kind"]) for m in r["mixes"]] == [("for-you", "for_you")] and r["mixes"][0]["tracks"] == r["tracks"]
    assert r["albums"] == [] and r["pending"] is True and started == [user]

    # The previous shape (genre mixes, no version) is served too, and refreshed.
    write_cache(home._fy_key(user), {"tracks": [{"track": old.model_dump(mode="json", by_alias=True), "because": "Kanye West"}],
                                     "mixes": [], "albums": [], "artists": [], "complete": True, "seeds": 2})
    r = client.get("/api/home/for-you").json()
    assert [t["id"] for t in r["tracks"]] == ["v_cudi00001"] and r["pending"] is True and started == [user, user]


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
