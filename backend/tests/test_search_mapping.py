"""Search mapping: top-result artist shape, filtered album/artist fill, artist-name override."""
import asyncio

from app import youtube_service as yt

TOP_ARTIST = {
    "category": "Top result",
    "resultType": "artist",
    "subscribers": "23.5M",
    "artists": [{"name": "Frank Ocean", "id": "UCETYiBLjt2v-pcKSgf8pe6g"}],
    "thumbnails": [],
}


def _album(i):
    return {"resultType": "album", "browseId": f"MPRE{i}", "title": f"Album {i}", "type": "Album", "artists": [{"name": "X"}]}


def _artist(name, bid):
    return {"resultType": "artist", "artist": name, "browseId": bid, "thumbnails": []}


def _run(monkeypatch, mixed, *, albums=(), artists=()):
    def fake_ytm(query, filt):
        return {None: list(mixed), "songs": [], "albums": list(albums), "artists": list(artists), "videos": []}[filt]

    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    return asyncio.run(yt.search("q"))


def test_top_result_artist_reads_id_from_artists(monkeypatch):
    r = _run(monkeypatch, [TOP_ARTIST])
    assert r.top and r.top.type == "artist"
    assert r.top.artist.browse_id == "UCETYiBLjt2v-pcKSgf8pe6g"
    assert r.top.artist.name == "Frank Ocean"


def test_filtered_albums_fill_beyond_mixed(monkeypatch):
    r = _run(monkeypatch, [_album(1)], albums=[_album(i) for i in range(1, 21)])
    assert [a.browse_id for a in r.albums][:2] == ["MPRE1", "MPRE2"]
    assert len(r.albums) == 20  # merged without duplicating MPRE1


def test_artist_name_query_promotes_artist_over_other_song(monkeypatch):
    song = {"category": "Top result", "resultType": "song", "videoId": "v1", "title": "Snooze", "artists": [{"name": "SZA"}]}
    def fake_ytm(query, filt):
        return {None: [song], "songs": [], "albums": [], "artists": [_artist("SZA", "UCsza")], "videos": []}[filt]
    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    r = asyncio.run(yt.search("sza"))
    assert r.top.type == "artist" and r.top.artist.browse_id == "UCsza"


def test_exact_title_top_result_beats_namesake_artist(monkeypatch):
    song = {"category": "Top result", "resultType": "song", "videoId": "v2", "title": "Halo", "artists": [{"name": "Beyoncé"}]}
    def fake_ytm(query, filt):
        return {None: [song], "songs": [], "albums": [], "artists": [_artist("Halo", "UChalo")], "videos": []}[filt]
    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    r = asyncio.run(yt.search("halo"))
    assert r.top.type == "track" and r.top.track.title == "Halo"


def _vid(vid, title, channel="Chan"):
    return {"resultType": "video", "videoId": vid, "title": title, "artists": [{"name": channel}], "duration_seconds": 200}


def _flat(vid, title):
    return {"id": vid, "title": title, "channel": "Chan", "duration": 200}


def _search(monkeypatch, query, *, mixed=(), songs=(), videos=(), flat=()):
    def fake_ytm(q, filt):
        return {None: list(mixed), "songs": list(songs), "albums": [], "artists": [], "videos": list(videos)}[filt]

    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: list(flat))
    return asyncio.run(yt.search(query))


def test_youtube_is_ytm_videos_minus_songs_without_ytdlp(monkeypatch):
    song = {"resultType": "song", "videoId": "s1", "title": "Song", "artists": [{"name": "A"}]}

    def no_ytdlp(*_a):
        raise AssertionError("/api/search must not run yt-dlp")

    def fake_ytm(q, filt):
        return {None: [], "songs": [song], "albums": [], "artists": [], "videos": [_vid("v1", "Vid One"), _vid("s1", "Song")]}[filt]

    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", no_ytdlp)
    r, degraded = asyncio.run(yt.search_with_status("zzz"))
    assert [t.id for t in r.youtube] == ["v1"] and not degraded


def test_loose_song_promoted_to_top_when_top_is_other(monkeypatch):
    other = {"category": "Top result", "resultType": "song", "videoId": "o1", "title": "Different", "artists": [{"name": "B"}]}
    r = _search(monkeypatch, "drake asthma team", mixed=[other], videos=[_vid("v1", "Asthma Team", "Drake")])
    assert r.top.type == "track" and r.top.track.id == "v1"


def test_loose_song_promoted_when_top_is_null(monkeypatch):
    r = _search(monkeypatch, "drake asthma team", videos=[_vid("v1", "Asthma Team", "Drake")])
    assert r.top and r.top.track.id == "v1"


def test_loose_song_does_not_override_title_contained_top(monkeypatch):
    top = {"category": "Top result", "resultType": "song", "videoId": "o1", "title": "Asthma Team", "artists": [{"name": "Drake"}]}
    r = _search(monkeypatch, "drake asthma team", mixed=[top], videos=[_vid("v1", "Asthma Team", "Drake")])
    assert r.top.track.id == "o1"


def test_no_promotion_when_youtube_title_not_in_query(monkeypatch):
    r = _search(monkeypatch, "drake", videos=[_vid("v1", "Totally Other Song")])
    assert r.top is None or r.top.type != "track" or r.top.track.id != "v1"


# ---------------------------------------------------------------- speed contract

import threading  # noqa: E402
import time  # noqa: E402

import pytest  # noqa: E402

from app.routers import catalog  # noqa: E402


@pytest.fixture()
def hang_release():
    release = threading.Event()
    yield release
    release.set()


def test_hanging_call_is_time_boxed_and_degraded(monkeypatch, hang_release):
    song = {"resultType": "song", "videoId": "s1", "title": "Song", "artists": [{"name": "A"}]}

    def fake_ytm(q, filt):
        if filt == "albums":
            hang_release.wait(30)
        return {None: [], "songs": [song], "albums": [], "artists": [], "videos": []}[filt]

    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    t0 = time.monotonic()
    r, degraded = asyncio.run(yt.search_with_status("q"))
    assert time.monotonic() - t0 < 4.5
    assert degraded and [t.id for t in r.songs] == ["s1"] and r.albums == []


def test_all_core_calls_failing_is_an_extraction_error(monkeypatch):
    def boom(q, filt):
        raise RuntimeError("HTTP 500")

    monkeypatch.setattr(yt, "_ytm_search_blocking", boom)
    with pytest.raises(yt.ExtractionError):
        asyncio.run(yt.search_with_status("q"))


def _cache_ttl(cache, key):
    return cache._items[key][0] - time.monotonic()


def test_search_route_caches_degraded_briefly(login, client, monkeypatch):
    login()
    catalog.search_cache.clear()
    calls = []

    def fake_ytm(q, filt):
        calls.append(filt)
        if filt == "artists" and q.lower() == "slow":
            raise RuntimeError("timed out")
        return []

    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    assert client.get("/api/search", params={"q": "Slow"}).status_code == 200
    assert client.get("/api/search", params={"q": "fine"}).status_code == 200
    assert _cache_ttl(catalog.search_cache, "slow") <= catalog.DEGRADED_TTL
    assert _cache_ttl(catalog.search_cache, "fine") > catalog.DEGRADED_TTL
    n = len(calls)
    client.get("/api/search", params={"q": "slow"})
    assert len(calls) == n  # served from cache


def test_search_youtube_route(login, client, monkeypatch):
    login()
    catalog.youtube_search_cache.clear()
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [_flat("f1", "Flat One"), _flat("f2", "Two")])
    body = client.get("/api/search/youtube", params={"q": "abc"}).json()
    assert [t["videoId"] for t in body] == ["f1", "f2"] and body[0]["source"] == "youtube"
    assert _cache_ttl(catalog.youtube_search_cache, "abc") > catalog.DEGRADED_TTL
    assert client.get("/api/search/youtube", params={"q": " "}).json() == []


def test_search_youtube_failure_is_empty_and_short_lived(login, client, monkeypatch):
    login()
    catalog.youtube_search_cache.clear()

    def forbidden(*_a, **_k):
        raise RuntimeError("HTTP Error 403: Forbidden")

    monkeypatch.setattr(yt, "_ytdlp_search_blocking", forbidden)
    r = client.get("/api/search/youtube", params={"q": "abc"})
    assert r.status_code == 200 and r.json() == []
    assert _cache_ttl(catalog.youtube_search_cache, "abc") <= catalog.DEGRADED_TTL


def test_search_youtube_hang_is_time_boxed(login, client, monkeypatch, hang_release):
    login()
    catalog.youtube_search_cache.clear()
    monkeypatch.setattr(yt, "YOUTUBE_SEARCH_SECONDS", 0.3)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: hang_release.wait(30) and [])
    t0 = time.monotonic()
    assert client.get("/api/search/youtube", params={"q": "abc"}).json() == []
    assert time.monotonic() - t0 < 2
