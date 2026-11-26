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
from app.tracks_repo import iso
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
    # Two artist top songs to one radio song; Kanye capped at 3 (two familiar, one explore). Stronger
    # (Kanye) moves back: never the same artist twice in a row, an artist's songs spread out.
    assert [t["id"] for t in r["tracks"]] == [
        "kanyeheart1", "v_relhit001", "spotify:h:run", "v_cudi00001", "spotify:h:pink", "v_stronger1",
        "adelelove11", "v_cudi00002", "v_travis001", "v_cudi00003"]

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
    # Radio artists' genres: the Gee artists rap under a narrower hip hop name, the Poppers pop; Main
    # Artist 0 has none cached (left out of genre mixes).
    set_genres(**{f"Gee_{i}": ["southern hip hop"] for i in range(1, 7)}, **{f"Popper_{i}": ["pop"] for i in range(3)})
    radio = Radio(radio=GENRE_RADIO)
    monkeypatch.setattr(home.yt, "related", radio)
    asyncio.run(home.refresh_for_you(uid()))
    # Each seed's radio read once, though Kanye seeds the main mix and hip hop, Bea / Cee hip hop.
    # Trap (Bea and Cee) overlaps hip hop (Kanye, Bea, Cee) by Jaccard 2/3: never planned, no radio of its own.
    assert sorted(radio.calls) == sorted(["kanyeheart1", "beaseed0001", "ceeseed0001", "adelelove11", "frankseed01"])

    r = client.get("/api/home/for-you").json()
    assert r["tracks"] == r["mixes"][0]["tracks"]
    main = [t["id"] for t in r["tracks"]]
    assert main == ["kanyeheart1", "v_main000000", "beaseed0001", "v_main000001", "ceeseed0001", "v_main000002",
                    "frankseed01", "v_main000003", "adelelove11", gsong(1, "a").id]
    assert [(m["id"], m["kind"], m["genre"]) for m in r["mixes"]] == [
        ("for-you", "for_you", None), ("genre:hip-hop", "genre", "hip hop"), ("genre:pop", "genre", "pop")]
    hip = [t["id"] for t in r["mixes"][1]["tracks"]]
    # Its familiar songs are the hip hop artists' (overlap with For You allowed), then its explore songs.
    assert hip[:5] == ["kanyeheart1", gsong(2, "a").id, "beaseed0001", gsong(3, "a").id, "ceeseed0001"]
    assert gsong(1, "a").id not in hip and gsong(1, "b").id in hip
    assert [t["id"] for t in r["mixes"][2]["tracks"]] == ["frankseed01", "v_pop0000000", "adelelove11", "v_pop0000001", "v_pop0000002"]
    explore = [t["id"] for m in r["mixes"] for t in m["tracks"] if not t["id"].endswith(("seed0001", "seed01", "heart1", "love11"))]
    assert len(explore) == len(set(explore))  # no explore song in two mixes


def test_genre_mix_checks_each_explore_song(login, client, monkeypatch):
    """A song's own tags beat its artist's genres: a Gee song Last.fm tags pop stays out of the hip
    hop mix though Gee raps; an untagged song by an artist with no known genre stays out too."""
    login()
    genre_library()
    monkeypatch.setattr(home, "FY_SEEDS", 1)
    monkeypatch.setattr(home, "FY_GENRE_MIN_FAMILIAR", 2)
    monkeypatch.setattr(home, "FY_MIX_MIN", 4)
    set_genres(**{f"Gee_{i}": ["southern hip hop"] for i in range(1, 7)}, **{f"Popper_{i}": ["pop"] for i in range(3)})
    set_track_tags("Gee 2", "G2 a", [("pop", 100), ("hip hop", 10)])
    set_track_tags("Gee 3", "G3 a", [("trap", 100)])
    monkeypatch.setattr(home.yt, "related", Radio(radio=GENRE_RADIO))
    asyncio.run(home.refresh_for_you(uid()))
    r = client.get("/api/home/for-you").json()
    hip = next(m for m in r["mixes"] if m["genre"] == "hip hop")
    ids = [t["id"] for t in hip["tracks"]]
    assert gsong(3, "a").id in ids and gsong(2, "a").id not in ids and gsong(2, "b").id in ids
    assert not any(i.startswith("v_main") for i in ids)  # Main Artist 0-3: no genre known


def test_genre_with_one_seed_is_skipped(login, monkeypatch):
    login()
    genre_library()
    set_genres(Frank=["folk"])  # pop now has one seed (Adele)
    _seeds, genre_seeds, _mine = home._seeds(uid(), ["hip hop", "pop", "folk", "trap"])
    # Bea and Cee are trap artists on MusicBrainz, but an artist's genres never make a subgenre mix.
    assert [(g, [v for v, _a in gs]) for g, gs in genre_seeds] == [
        ("hip hop", ["kanyeheart1", "beaseed0001", "ceeseed0001"])]
    # Last.fm tags their songs trap: now they seed trap (and still hip hop).
    set_track_tags("Bea", "Bee Song", [("trap", 100), ("hip-hop", 60)])
    set_track_tags("Cee", "Cee Song", [("Trap", 80), ("seen live", 100)])
    _seeds, genre_seeds, _mine = home._seeds(uid(), ["hip hop", "pop", "folk", "trap"])
    assert [(g, [v for v, _a in gs]) for g, gs in genre_seeds] == [
        ("hip hop", ["kanyeheart1", "beaseed0001", "ceeseed0001"]), ("trap", ["beaseed0001", "ceeseed0001"])]


def set_track_tags(artist: str, title: str, tags: list[tuple[str, int]]) -> None:
    from app import lastfm

    write_cache(lastfm.track_cache_key(artist, title), {"v": [list(t) for t in tags]})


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


def test_v2_blend_cache_is_served_and_refreshed(login, client, monkeypatch):
    login()
    library()
    user = uid()
    fam = song("kanyeheart1", "Heartless", "Kanye West", KANYE, album="808s")
    new = song("v_cudi00001", "Day 'n' Nite", "Kid Cudi", CUDI)
    write_cache(home._fy_key(user), {
        "v": 2, "mixes": [{"id": "for-you", "kind": "for_you", "genre": None,
                           "tracks": [{"track": fam.model_dump(mode="json", by_alias=True), "tag": "familiar"}]}],
        "new": [{"track": new.model_dump(mode="json", by_alias=True), "because": None}],
        "albums": [], "artists": [], "complete": True, "seeds": 2})
    started: list[int] = []
    monkeypatch.setattr(home, "_start_for_you", started.append)
    r = client.get("/api/home/for-you").json()
    assert [(m["id"], [t["id"] for t in m["tracks"]]) for m in r["mixes"]] == [
        ("for-you", ["kanyeheart1"]), ("new-for-you", ["v_cudi00001"])]
    assert all(m["updatedAt"] == r["updatedAt"] for m in r["mixes"])  # no per-mix time cached yet: the refresh time
    assert r["pending"] is True and started == [user]


# ---------------------------------------------------------------- genre picking and sequencing

def fam(i: int, artist: str, score: float = 1.0) -> home._Fam:
    return home._Fam(f"{artist}|s{i}", song(f"f{artist}{i:08d}"[:11], f"S{i}", artist, None), artist, artist, None, score)


def test_pick_genres_skips_overlapping_genres(monkeypatch):
    monkeypatch.setattr(home, "FY_GENRE_MIN_FAMILIAR", 2)
    from app.song_genres import SongGenres

    fams = [fam(i, a) for a in "ABCDEF" for i in range(2)]

    def track(*gs: str) -> SongGenres:
        return SongGenres(tuple((g, 1.0) for g in gs), "track")

    by_artist = {"A": track("hip hop", "trap"), "B": track("southern hip hop", "trap"), "C": track("trap"),
                 "D": track("r&b"), "E": track("contemporary r&b"),
                 "F": SongGenres((("trap", 0.5),), "artist")}  # artist-level: hip hop at most
    smap = {f.song: by_artist[f.artist] for f in fams}
    picked = home._pick_genres(["hip hop", "trap", "r&b", "contemporary r&b"], fams, smap)
    # Narrower genres count ("southern hip hop", "trap" are hip hop); trap (A, B, C; never F) is hip
    # hop's artists again (Jaccard 0.75): skipped; contemporary r&b has one artist only: no mix.
    assert [(g, sorted({f.artist for f in m})) for g, m in picked] == [("hip hop", ["A", "B", "C", "F"]), ("r&b", ["D", "E"])]
    assert home._fits("hip hop", track("southern hip hop")) and home._fits("hip hop", track("trap"))
    assert not home._fits("pop", track("pop rap")) and not home._fits("hip hop", None)
    assert not home._fits("trap", by_artist["F"]) and home._fits("hip hop", by_artist["F"])


def test_spread_never_repeats_an_artist_back_to_back():
    def e(i: int, artist: str, tag: str) -> dict:
        return {"track": {"id": f"t{i}", "artist": artist}, "tag": tag}

    entries = [e(0, "A", "familiar"), e(1, "A", "explore"), e(2, "A", "familiar"), e(3, "B", "explore"),
               e(4, "B", "familiar"), e(5, "C", "explore"), e(6, "D", "familiar"), e(7, "E", "explore"),
               e(8, "F", "familiar")]
    out = home._spread(entries, lambda x: x["track"]["artist"], first="t4")
    arts = [x["track"]["artist"] for x in out]
    assert out[0]["track"]["id"] == "t4" and sorted(x["track"]["id"] for x in out) == sorted(x["track"]["id"] for x in entries)
    assert all(a != b for a, b in zip(arts, arts[1:]))
    a_at = [i for i, a in enumerate(arts) if a == "A"]
    assert min(b - a for a, b in zip(a_at, a_at[1:])) >= 2
    fine = [e(0, "A", "familiar"), e(1, "B", "explore"), e(2, "C", "familiar")]
    assert home._spread(fine, lambda x: x["track"]["artist"]) is fine  # already spaced: kept as is


def overlap_library():
    """Eight artists, two played songs each. Soul: S1-S4; funk: S3-S7 (Jaccard 2/7 with soul, so both
    are planned; S3 / S4 songs go to whichever comes first only); groove: S1, S2, S8 (Jaccard 0.4 with
    soul, but 4 of its 6 songs are soul's: skipped)."""
    out = []
    for i in range(1, 9):
        for j in range(2):
            t = track(f"ovl{i}s{j}00000"[:11], title=f"Song {i}{j}", artist=f"S{i}", artistId=f"UCovl{i:020d}", album=f"A{i}")
            put(t)
            play(t, n=10 - i, at=RECENT)
            out.append(t)
    set_genres(S1=["soul", "groove"], S2=["soul", "groove"], S3=["soul", "funk"], S4=["soul", "funk"],
               S5=["funk"], S6=["funk"], S7=["funk"], S8=["groove"])
    return out


def test_genre_mixes_are_distinct_and_spread(login, client, monkeypatch):
    login()
    overlap_library()
    monkeypatch.setattr(home, "FY_GENRE_MIN_FAMILIAR", 2)
    monkeypatch.setattr(home, "FY_MIX_MIN", 4)
    monkeypatch.setattr(home.yt, "related", Radio(radio={}))
    asyncio.run(home.refresh_for_you(uid()))
    r = client.get("/api/home/for-you").json()
    genre_mixes = [m for m in r["mixes"] if m["kind"] == "genre"]
    # Groove is skipped whichever of soul / funk the profile ranks first: 4 of its 6 songs are taken.
    assert sorted(m["genre"] for m in genre_mixes) == ["funk", "soul"]
    first, second = ({t["id"] for t in m["tracks"]} for m in genre_mixes)
    assert not first & second  # no song in two genre mixes
    by_genre = {m["genre"]: {t["artist"] for t in m["tracks"]} for m in genre_mixes}
    shared = {"S3", "S4"}  # soul and funk artists: their songs are in the first genre mix only
    assert by_genre[genre_mixes[0]["genre"]] >= shared and not by_genre[genre_mixes[1]["genre"]] & shared
    for m in r["mixes"]:
        arts = [t["artist"] for t in m["tracks"]]
        assert all(a != b for a, b in zip(arts, arts[1:])), m["id"]


# ---------------------------------------------------------------- weekly New for You

WED = datetime(2026, 11, 25, 15, 0, tzinfo=timezone.utc)


def test_new_for_you_is_kept_for_the_week(login, client, monkeypatch):
    login()
    library()
    user = uid()
    monkeypatch.setattr(home, "FY_BLEND", 4)
    extra = [song(f"v_wk{i:07d}", f"Week {i}", f"Weeker {i}", f"UCwk{i:021d}") for i in range(4)]
    radio = {**RADIO, "adelelove11": [*RADIO["adelelove11"], song("v_cudi00004", "Soundtrack 2 My Life", "Kid Cudi", CUDI)]}
    monkeypatch.setattr(home.yt, "related", Radio(radio=radio))
    monkeypatch.setattr(home, "_now", lambda: WED)
    asyncio.run(home.refresh_for_you(user))
    r = client.get("/api/home/for-you").json()
    new = next(m for m in r["mixes"] if m["kind"] == "new_for_you")
    first = [t["id"] for t in new["tracks"]]
    assert first and new["updatedAt"] == "2026-11-23T00:00:00.000Z"  # the Monday the week began

    # Thursday: the radio has moved on, New for You has not.
    monkeypatch.setattr(home.yt, "related", Radio(radio={**radio, "kanyeheart1": [*extra, *radio["kanyeheart1"]]}))
    monkeypatch.setattr(home, "_now", lambda: WED + timedelta(days=1))
    asyncio.run(home.refresh_for_you(user))
    r = client.get("/api/home/for-you").json()
    new = next(m for m in r["mixes"] if m["kind"] == "new_for_you")
    assert [t["id"] for t in new["tracks"]] == first and new["updatedAt"] == "2026-11-23T00:00:00.000Z"
    blends = {t["id"] for m in r["mixes"] if m["kind"] in ("for_you", "genre") for t in m["tracks"]}
    assert not blends & set(first)

    # Next Monday: rebuilt from the radio as it is now.
    monkeypatch.setattr(home, "_now", lambda: WED + timedelta(days=5))
    asyncio.run(home.refresh_for_you(user))
    r = client.get("/api/home/for-you").json()
    new = next(m for m in r["mixes"] if m["kind"] == "new_for_you")
    assert [t["id"] for t in new["tracks"]] != first and new["updatedAt"] == "2026-11-30T00:00:00.000Z"
    assert any(t["id"].startswith("v_wk") for m in r["mixes"] for t in m["tracks"])


# ---------------------------------------------------------------- On Repeat, Repeat Rewind, Release Radar

def repeat_library() -> dict[str, list[str]]:
    """Recent heavy rotation (12 songs over 4 artists, plus a 4th song of one artist and an interlude)
    and old favourites (12 over 4 artists, edge cases around the windows)."""
    ids: dict[str, list[str]] = {"repeat": [], "rewind": []}
    for i in range(12):
        t = track(f"rep{i:08d}", title=f"Repeat {i}", artist=f"Rep {i % 4}", artistId=f"UCrep{i % 4:020d}", album="R")
        put(t)
        play(t, n=2 + i, at=NOW - timedelta(days=5))
        ids["repeat"].append(t["id"])
    fourth = track("rep4th00001", title="Repeat Extra", artist="Rep 0", artistId=f"UCrep{0:020d}", album="R")
    skit = track("repskit0001", title="Night (Interlude)", artist="Rep 9", album="R")
    once = track("reponce0001", title="Once", artist="Rep 8", album="R")
    put(fourth, skit, once)
    play(fourth, n=2, at=NOW - timedelta(days=6))  # Rep 0's 4th song (ties Repeat 0, played before it): over the cap
    play(skit, n=30, at=NOW - timedelta(days=5))
    play(once, n=1, at=NOW - timedelta(days=5))  # once is not on repeat
    for i in range(12):
        t = track(f"old{i:08d}", title=f"Old {i}", artist=f"Old {i % 4}", artistId=f"UCold{i % 4:020d}", album="O")
        put(t)
        play(t, n=5 + i, at=NOW - timedelta(days=300))
        if i == 0:
            play(t, n=1, at=NOW - timedelta(days=10))  # near zero lately: still rewound
        ids["rewind"].append(t["id"])
    back = track("oldback0001", title="Back Again", artist="Old 7", album="O")
    ancient = track("oldancient1", title="Ancient", artist="Old 8", album="O")
    light = track("oldlight001", title="Light", artist="Old 9", album="O")
    put(back, ancient, light)
    play(back, n=20, at=NOW - timedelta(days=300))
    play(back, n=2, at=NOW - timedelta(days=60))  # played again lately: not a rewind
    play(ancient, n=20, at=NOW - timedelta(days=800))  # before the window
    play(light, n=4, at=NOW - timedelta(days=300))  # too few
    return ids


def test_on_repeat_and_repeat_rewind(login, client, monkeypatch):
    login()
    ids = repeat_library()
    monkeypatch.setattr(home.yt, "related", Radio(radio={}))
    asyncio.run(home.refresh_for_you(uid()))
    r = client.get("/api/home/for-you").json()
    mixes = {m["kind"]: m for m in r["mixes"]}
    rep = [t["id"] for t in mixes["on_repeat"]["tracks"]]
    assert mixes["on_repeat"]["id"] == "on-repeat" and sorted(rep) == sorted(ids["repeat"])
    assert rep[0] == "rep00000011"  # the most played first
    rew = [t["id"] for t in mixes["repeat_rewind"]["tracks"]]
    assert mixes["repeat_rewind"]["id"] == "repeat-rewind" and sorted(rew) == sorted(ids["rewind"])
    assert rew[0] == "old00000011"
    for m in (mixes["on_repeat"], mixes["repeat_rewind"]):
        arts = [t["artist"] for t in m["tracks"]]
        assert all(a != b for a, b in zip(arts, arts[1:])) and m["updatedAt"]
    kinds = [m["kind"] for m in r["mixes"]]
    assert kinds.index("on_repeat") < kinds.index("repeat_rewind") == len(kinds) - 1


def test_repeat_mixes_need_ten_songs(login, client, monkeypatch):
    login()
    for i in range(9):
        t = track(f"few{i:08d}", title=f"Few {i}", artist=f"Few {i % 3}", album="F")
        put(t)
        play(t, n=3, at=NOW - timedelta(days=5))
        o = track(f"fold{i:07d}", title=f"Few Old {i}", artist=f"Few Old {i % 3}", album="F")
        put(o)
        play(o, n=6, at=NOW - timedelta(days=400))  # qualifies for Repeat Rewind, but only 9 of them
    monkeypatch.setattr(home.yt, "related", Radio(radio={}))
    asyncio.run(home.refresh_for_you(uid()))
    kinds = [m["kind"] for m in client.get("/api/home/for-you").json()["mixes"]]
    assert "on_repeat" not in kinds and "repeat_rewind" not in kinds


def sp_id(n: int) -> str:
    return f"{n:022d}"


def release(n: int, title: str, artist: str, days_ago: int, kind: str = "single") -> dict:
    return {"browseId": f"spotify:{sp_id(n)}", "title": title, "artist": artist, "artistId": None,
            "releaseDate": (datetime.now().astimezone().date() - timedelta(days=days_ago)).isoformat(),
            "kind": kind, "trackCount": 3, "artworkUrl": None}


def sp_album(n: int, title: str, artist: str, songs: list[str]) -> None:
    rows = [{"id": f"spotify:{n:02d}{i:020d}", "title": t, "artist": artist, "album": title,
             "albumId": f"spotify:{sp_id(n)}", "disc": 1, "number": i + 1, "duration": 180.0, "explicit": False}
            for i, t in enumerate(songs)]
    write_cache(f"spcat:album:{sp_id(n)}", {"v": {"album": {"id": f"spotify:{sp_id(n)}", "title": title, "art": None},
                                                  "tracks": rows}})


def test_release_radar(login, client, monkeypatch):
    login()
    library()  # Kanye played most, Adele liked
    repeat_library()
    user = uid()
    monkeypatch.setattr(home.spc, "enabled", lambda: True)
    write_cache(home._key(user), {"complete": True, "items": [
        release(1, "New LP", "Kanye West", 3, "album"),
        release(2, "Kanye Single", "Kanye West", 5),
        release(3, "Late Single", "Kanye West", 6),
        release(4, "Adele EP", "Adele", 1, "ep"),
        release(5, "Old Single", "Adele", 20),
    ]})
    sp_album(1, "New LP", "Kanye West", ["Intro", "Track One", "Track Two", "Track Three"])
    sp_album(2, "Kanye Single", "Kanye West", ["Kanye Single"])
    sp_album(3, "Late Single", "Kanye West", ["Late Single"])
    sp_album(4, "Adele EP", "Adele", ["EP One", "EP Two"])
    sp_album(5, "Old Single", "Adele", ["Old Single"])
    monkeypatch.setattr(home.yt, "related", Radio(radio={}))
    asyncio.run(home.refresh_for_you(user))
    r = client.get("/api/home/for-you").json()
    radar = next(m for m in r["mixes"] if m["kind"] == "release_radar")
    # Kanye first (most played), 3 at most: the album's first two songs (no intro), then a single; Adele's EP.
    assert radar["id"] == "release-radar"
    assert [t["title"] for t in radar["tracks"]] == ["Track One", "EP One", "Track Two", "EP Two", "Kanye Single"]
    assert all(t["source"] == "spotify" for t in radar["tracks"])
    now = datetime.now().astimezone()
    friday = (now - timedelta(days=(now.weekday() - 4) % 7)).replace(hour=0, minute=0, second=0, microsecond=0)
    assert radar["updatedAt"] == iso(friday)
    assert [m["kind"] for m in r["mixes"]][:3] == ["for_you", "on_repeat", "release_radar"]
    assert r["mixes"][-1]["kind"] == "repeat_rewind"

    # Within the week the radar is not built again (no Spotify lookup).
    async def boom(_id):
        raise AssertionError("looked up again")

    monkeypatch.setattr(home.spc, "album", boom)
    asyncio.run(home.refresh_for_you(user))
    again = next(m for m in client.get("/api/home/for-you").json()["mixes"] if m["kind"] == "release_radar")
    assert again["tracks"] == radar["tracks"]


def test_release_radar_retries_an_incomplete_week(login, client, monkeypatch):
    login()
    library()
    user = uid()
    monkeypatch.setattr(home.spc, "enabled", lambda: True)
    # Some artist lookups failed when the new releases were read: the radar is built but not kept for the week.
    write_cache(home._key(user), {"complete": False, "items": [release(1, "New LP", "Kanye West", 3, "album")]})
    sp_album(1, "New LP", "Kanye West", ["One", "Two", "Three"])
    monkeypatch.setattr(home.yt, "related", Radio(radio={}))
    asyncio.run(home.refresh_for_you(user))
    assert home._read_key(home._fy_key(user))[0]["release_radar"]["complete"] is False
    looked: list[str] = []
    real = home.spc.album

    async def spy(album_id):
        looked.append(album_id)
        return await real(album_id)

    monkeypatch.setattr(home.spc, "album", spy)
    asyncio.run(home.refresh_for_you(user))
    assert looked == [sp_id(1)]


def test_release_radar_needs_five_songs(login, client, monkeypatch):
    login()
    library()
    user = uid()
    monkeypatch.setattr(home.spc, "enabled", lambda: True)
    write_cache(home._key(user), {"complete": True, "items": [release(2, "Kanye Single", "Kanye West", 5)]})
    sp_album(2, "Kanye Single", "Kanye West", ["Kanye Single"])
    monkeypatch.setattr(home.yt, "related", Radio(radio={}))
    asyncio.run(home.refresh_for_you(user))
    assert "release_radar" not in [m["kind"] for m in client.get("/api/home/for-you").json()["mixes"]]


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
