"""Spotify-first search: Spotify picks the official songs/albums/artists, YT Music supplies the audio."""
import asyncio
import sys
import time

import pytest

from app import external_cache
from app import schemas as s
from app import spotify_catalog as spc
from app import spotify_search as ss
from app import youtube_service as yt
from app.db import run_db
from app.routers import catalog

COLE = "coleAAAAAAAAAAAAAAAAAA"
FOUR = "4yeoAAAAAAAAAAAAAAAAAA"
LOST = "lostAAAAAAAAAAAAAAAAAA"


def _sp_track(tid, name, secs, explicit=True, album=(FOUR, "4 Your Eyez Only"), artist="J. Cole"):
    return {"id": tid.ljust(22, "x"), "name": name, "duration_ms": secs * 1000, "explicit": explicit,
            "artists": [{"id": COLE, "name": artist}], "disc_number": 1, "track_number": 1,
            "external_ids": {"isrc": f"US{tid}"},
            "album": {"id": album[0], "name": album[1], "images": [{"url": "https://i.scdn.co/a", "width": 640}]}}


def _sp_album(aid, name, year="2016", tracks=10):
    return {"id": aid, "name": name, "album_type": "album", "total_tracks": tracks, "release_date": f"{year}-12-09",
            "artists": [{"id": COLE, "name": "J. Cole"}], "images": [{"url": "https://i.scdn.co/b", "width": 640}]}


SP_ANSWER = {
    "tracks": {"items": [
        _sp_track("neighbors", "Neighbors", 216),        # pairs with YT's song
        _sp_track("change", "Change", 331),               # YT's copy is 6 s longer: stays spotify:
        _sp_track("deja", "Deja Vu - Remix", 264),        # YT has the original only: stays spotify:
    ]},
    "albums": {"items": [_sp_album(FOUR, "4 Your Eyez Only"), _sp_album("4yeoCLEANAAAAAAAAAAAAA", "4 Your Eyez Only"),
                         _sp_album(LOST, "Lost Tape")]},
    "artists": {"items": [{"id": COLE, "name": "J. Cole", "images": [{"url": "https://i.scdn.co/c", "width": 640}]},
                          {"id": "otherAAAAAAAAAAAAAAAAA", "name": "Someone Else", "images": []}]},
}


def _ytm_song(vid, title, secs, explicit=True):
    return {"resultType": "song", "videoId": vid, "title": title, "duration_seconds": secs, "isExplicit": explicit,
            "artists": [{"name": "J. Cole", "id": "UCcole"}], "album": {"name": "4 Your Eyez Only", "id": "MPREb_4yeo"},
            "thumbnails": []}


YT_SONGS = [_ytm_song("vidNeighbor", "Neighbors", 216), _ytm_song("vidChange01", "Change", 337),
            _ytm_song("vidDejaVu01", "Deja Vu", 264), _ytm_song("vidExtra001", "Extra Song", 200)]
YT_VIDEOS = []
YT_ALBUMS = [{"resultType": "album", "browseId": "MPREb_4yeo", "title": "4 Your Eyez Only", "type": "Album",
              "year": "2016", "artists": [{"name": "J. Cole", "id": "UCcole"}], "thumbnails": []}]
YT_ARTISTS = [{"resultType": "artist", "artist": "J. Cole", "browseId": "UCcole", "thumbnails": []},
              {"resultType": "artist", "artist": "Cole Swindell", "browseId": "UCswin", "thumbnails": []}]


def _fake_ytm(query, filt):
    return {None: [], "songs": YT_SONGS, "albums": YT_ALBUMS, "artists": YT_ARTISTS, "videos": YT_VIDEOS}[filt]


@pytest.fixture()
def fake_spotify(monkeypatch):
    calls = []

    async def get(path, params=None):
        calls.append((path, params))
        if path == "search":
            return SP_ANSWER
        if path == "artists/otherAAAAAAAAAAAAAAAAA":
            return {"id": "otherAAAAAAAAAAAAAAAAA", "name": "Someone Else"}
        raise AssertionError(path)

    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "_get", get)
    monkeypatch.setattr(yt, "_ytm_search_blocking", _fake_ytm)
    catalog.search_cache.clear()
    ss.search_cache.clear()
    return calls


def test_same_recording_rules():
    yt_track = s.Track(id="v", video_id="v", source="ytmusic", title="Neighbors", original_title="Neighbors",
                       artist="J. Cole", duration=216, explicit=True)
    row = {"title": "Neighbors", "artist": "J. Cole", "duration": 218.0, "explicit": True}
    assert ss.same_recording(row, yt_track)
    assert not ss.same_recording({**row, "duration": 220.0}, yt_track)  # over 3 s apart
    assert not ss.same_recording({**row, "title": "Neighbors (Live)"}, yt_track)
    assert not ss.same_recording({**row, "artist": "Someone Else"}, yt_track)
    assert ss.same_recording({**row, "title": "Neighbors (feat. Nobody) - 2016 Remaster"}, yt_track)


def test_search_is_spotify_first(login, client, fake_spotify):
    login()
    body = client.get("/api/search", params={"q": "j cole"}).json()
    assert body["spotify"] is True
    songs = body["songs"]
    # Spotify's songs in Spotify's order, then YT songs Spotify did not list.
    assert [t["id"] for t in songs] == ["vidNeighbor", f"spotify:{'change'.ljust(22, 'x')}",
                                       f"spotify:{'deja'.ljust(22, 'x')}", "vidChange01", "vidDejaVu01", "vidExtra001"]
    paired = songs[0]
    assert paired["videoId"] == "vidNeighbor" and paired["source"] == "ytmusic"
    assert paired["artworkUrl"].startswith("/api/img") and "scdn" in paired["artworkUrl"]
    assert paired["artistId"] == "UCcole" and paired["albumId"] == "MPREb_4yeo"
    catalog_only = songs[1]
    assert catalog_only["source"] == "spotify" and catalog_only["artistId"] == "UCcole"
    assert catalog_only["albumId"] == "MPREb_4yeo"  # its album paired: the YT album page opens

    albums = body["albums"]
    # The clean twin collapses; the paired album keeps YT's id; the Spotify-only album opens /album/spotify:.
    assert [a["browseId"] for a in albums] == ["MPREb_4yeo", f"spotify:{LOST}"]
    artists = body["artists"]
    assert [a["browseId"] for a in artists] == ["UCcole", "spotify:otherAAAAAAAAAAAAAAAAA", "UCswin"]
    assert "scdn" in artists[0]["artworkUrl"]
    assert len([c for c in fake_spotify if c[0] == "search"]) == 1


def test_search_seeds_tap_caches(login, client, fake_spotify):
    login()
    client.get("/api/search", params={"q": "j cole"})
    change = "change".ljust(22, "x")

    async def read(key):
        return await run_db(external_cache.read_cache, key, ss.ARTIST_YT_TTL)

    assert asyncio.run(spc.cached_track(change))["title"] == "Change"
    assert asyncio.run(read(f"spcat:track-full:{change}"))["v"]["isrc"] == "USchange"
    assert asyncio.run(read("catmap:MPREb_4yeo"))["v"] == f"spotify:{FOUR}"
    assert asyncio.run(read(f"catartist:spotify:{LOST}"))["v"] == "UCcole"


def test_artist_query_top_is_the_artist(login, client, fake_spotify):
    login()
    top = client.get("/api/search", params={"q": "J. Cole"}).json()["top"]
    assert top["type"] == "artist" and top["artist"]["browseId"] == "UCcole"
    assert "scdn" in top["artist"]["artworkUrl"]


def test_spotify_failure_falls_back_to_youtube_music(login, client, fake_spotify, monkeypatch):
    login()

    async def boom(path, params=None):
        raise spc.SpotifyError("429")

    monkeypatch.setattr(spc, "_get", boom)
    body = client.get("/api/search", params={"q": "j cole"}).json()
    assert body["spotify"] is False
    assert [t["id"] for t in body["songs"]] == ["vidNeighbor", "vidChange01", "vidDejaVu01", "vidExtra001"]
    assert catalog.search_cache._items["j cole"][0] - time.monotonic() <= catalog.DEGRADED_TTL


def test_slow_spotify_does_not_delay_search(login, client, fake_spotify, monkeypatch):
    login()

    async def slow(path, params=None):
        await asyncio.sleep(5)
        return SP_ANSWER

    monkeypatch.setattr(spc, "_get", slow)
    t0 = time.monotonic()
    body = client.get("/api/search", params={"q": "j cole"}).json()
    assert time.monotonic() - t0 < catalog.SPOTIFY_SEARCH_BUDGET + 1
    assert body["spotify"] is False and body["songs"][0]["id"] == "vidNeighbor"


def test_spotify_disabled_is_todays_search(login, client, monkeypatch):
    login()
    catalog.search_cache.clear()
    monkeypatch.setattr(yt, "_ytm_search_blocking", _fake_ytm)
    body = client.get("/api/search", params={"q": "j cole"}).json()
    assert body["spotify"] is False and len(body["songs"]) == 4
    assert catalog.search_cache._items["j cole"][0] - time.monotonic() > catalog.DEGRADED_TTL


def test_spotify_artist_opens_the_youtube_artist_page(login, client, fake_spotify, monkeypatch):
    login()
    client.get("/api/search", params={"q": "j cole"})  # remembers the unpaired artist's name
    searched = []

    async def search_artists(name):
        searched.append(name)
        return [s.ArtistSummary(browse_id="UCelse", name="Someone Else")]

    async def page(browse_id, **_kw):
        return s.ArtistPage(browse_id=browse_id, name="Someone Else")

    monkeypatch.setattr(yt, "search_artists", search_artists)
    monkeypatch.setattr(catalog, "artist_page", page)
    body = client.get("/api/artist/spotify:otherAAAAAAAAAAAAAAAAA").json()
    assert body["browseId"] == "UCelse"
    client.get("/api/artist/spotify:otherAAAAAAAAAAAAAAAAA")
    assert searched == ["Someone Else"]  # mapping cached
    assert client.get("/api/artist/spotify:notanid").status_code == 404


def test_pairing_needs_same_explicit_song_else_video():
    def t(vid, explicit, title="Humble"):
        return s.Track(id=vid, video_id=vid, source="ytmusic", title=title, original_title=title,
                       artist="Kendrick Lamar", duration=177, explicit=explicit)

    row = {"title": "HUMBLE.", "artist": "Kendrick Lamar", "duration": 177.0, "explicit": True}
    assert ss._pick(row, [t("clean", False), t("dirty", True)], [], set()).id == "dirty"
    assert ss._pick(row, [t("clean", False)], [], set()) is None  # a clean edition is another song
    assert ss._pick(row, [t("clean", False)], [t("video", False)], set()).id == "video"  # region-blocked song
    assert ss._pick(row, [t("dirty", True)], [], {"dirty"}) is None


def test_spotify_editions_collapse_explicit_first():
    clean = {"id": "spotify:c", "title": "Neighbors", "artist": "J. Cole", "duration": 216.5, "explicit": False}
    dirty = {**clean, "id": "spotify:d", "explicit": True}
    live = {**clean, "id": "spotify:l", "title": "Neighbors (Live)"}
    other = {**clean, "id": "spotify:o", "title": "Change"}
    assert [r["id"] for r in ss._dedupe_tracks([clean, other, dirty, live])] == ["spotify:d", "spotify:o", "spotify:l"]


def test_region_blocked_song_pairs_with_its_video(login, client, fake_spotify, monkeypatch):
    login()
    video = {"resultType": "video", "videoId": "vidChangeVd", "title": "Change", "duration_seconds": 331,
             "artists": [{"name": "J. Cole", "id": "UCcole"}], "thumbnails": []}
    monkeypatch.setattr(sys.modules[__name__], "YT_VIDEOS", [video])
    body = client.get("/api/search", params={"q": "j cole"}).json()
    change = body["songs"][1]
    assert change["id"] == "vidChangeVd" and change["albumId"] == "MPREb_4yeo"
    assert all(t["id"] != "vidChangeVd" for t in body["youtube"])
