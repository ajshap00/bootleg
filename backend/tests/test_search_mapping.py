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


def test_youtube_merges_ytm_videos_first_then_ytdlp_deduped(monkeypatch):
    song = {"resultType": "song", "videoId": "s1", "title": "Song", "artists": [{"name": "A"}]}
    r = _search(monkeypatch, "zzz", songs=[song],
                videos=[_vid("v1", "Vid One"), _vid("s1", "Song")],
                flat=[_flat("f1", "Flat One"), _flat("v1", "Vid One"), _flat("s1", "Song")])
    assert [t.id for t in r.youtube] == ["v1", "f1"]  # s1 is a song; v1 not duplicated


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
