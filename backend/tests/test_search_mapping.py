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
        return {None: list(mixed), "songs": [], "albums": list(albums), "artists": list(artists)}[filt]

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
        return {None: [song], "songs": [], "albums": [], "artists": [_artist("SZA", "UCsza")]}[filt]
    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    r = asyncio.run(yt.search("sza"))
    assert r.top.type == "artist" and r.top.artist.browse_id == "UCsza"


def test_exact_title_top_result_beats_namesake_artist(monkeypatch):
    song = {"category": "Top result", "resultType": "song", "videoId": "v2", "title": "Halo", "artists": [{"name": "Beyoncé"}]}
    def fake_ytm(query, filt):
        return {None: [song], "songs": [], "albums": [], "artists": [_artist("Halo", "UChalo")]}[filt]
    monkeypatch.setattr(yt, "_ytm_search_blocking", fake_ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    r = asyncio.run(yt.search("halo"))
    assert r.top.type == "track" and r.top.track.title == "Halo"
