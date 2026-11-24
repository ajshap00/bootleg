"""Custom albums (album names in track overrides), album suggestions, bulk rename, and artwork
overrides for songs and albums."""
import pytest
from conftest import track

from app import genius
from app import itunes
from app import schemas as s
from app import soundcloud_service as sc
from app import spotify_catalog as spc
from app.config import settings
from app.routers import catalog
from app.routers import unofficial as unofficial_router

WAYNE = "UCO9zJy7HWrIS3ojB4Lr7Yqw"
DRAKE = "UCbbbbbbbbbbbbbbbbbbbbbb"
UPLOADER = "UCaaaaaaaaaaaaaaaaaaaaaa"
LEAK1 = track("leak1111111", title="Leak One", artist="Uploader", source="youtube", artistId=UPLOADER)
LEAK2 = track("leak2222222", title="Leak Two", artist="Uploader", source="youtube", artistId=UPLOADER)
LEAK3 = track("leak3333333", title="Leak Three", artist="Uploader", source="youtube", artistId=UPLOADER)
REAL_ART = "/api/img?u=https%3A%2F%2Flh3.googleusercontent.com%2Freal"
NEW_ART = "https://i.ytimg.com/vi/leak1111111/maxresdefault.jpg"
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64


@pytest.fixture(autouse=True)
def _clean_caches():
    for c in (catalog.artist_cache, catalog.album_cache):
        c.clear()
    unofficial_router.listed.clear()
    catalog.last_artist_pages.clear()
    yield
    for c in (catalog.artist_cache, catalog.album_cache):
        c.clear()
    unofficial_router.listed.clear()


def edit(client, t, **body):
    r = client.put(f"/api/track-overrides/{t['id']}", json={"track": t, **body})
    assert r.status_code == 200, r.text
    return r.json()


def to_wayne(client, t, album, **extra):
    return edit(client, t, artist="Lil Wayne", artistIds=[WAYNE], album=album, **extra)


def wayne_page(**extra):
    page = s.ArtistPage(browse_id=WAYNE, name="Lil Wayne", albums=[
        s.AlbumSummary(browse_id="MPREb_c5", title="Tha Carter V", artist="Lil Wayne", year="2018"),
        s.AlbumSummary(browse_id="MPREb_c4", title="Tha Carter IV", artist="Lil Wayne", year="2011"),
    ], **extra)
    catalog.artist_cache.set(WAYNE, page)
    return page


def test_songs_sharing_a_custom_album_name_form_one_album_page(login, client):
    login()
    b = to_wayne(client, LEAK2, "Tha Carter V Leaks", trackNumber=2)
    a = to_wayne(client, LEAK1, "tha carter v  leaks", trackNumber=1)  # case and spacing ignored
    c = to_wayne(client, LEAK3, "Tha Carter V Leaks")  # unnumbered: after the numbered ones
    album_id = b["track"]["albumId"]
    assert album_id.startswith("custom:tha-carter-v-leaks-")
    assert a["track"]["albumId"] == album_id == c["track"]["albumId"]
    assert b["trackNumber"] == 2 and b["albumId"] is None  # derived, never stored
    page = client.get(f"/api/album/{album_id}").json()
    assert [t["id"] for t in page["tracks"]] == ["leak1111111", "leak2222222", "leak3333333"]
    assert (page["title"], page["artist"], page["artistId"], page["trackCount"]) == ("Tha Carter V Leaks", "Lil Wayne", WAYNE, 3)
    assert page["artworkUrl"] == LEAK1["artworkUrl"]  # the first song's
    # Played tracks link to it everywhere (stored originals keep no album).
    client.post("/api/history", json={"track": page["tracks"][0]})
    assert client.get("/api/history").json()[0]["track"]["albumId"] == album_id
    # Without track numbers the order is the date each song joined.
    edit(client, LEAK1, trackNumber=None)
    edit(client, LEAK2, trackNumber=None)
    assert [t["id"] for t in client.get(f"/api/album/{album_id}").json()["tracks"]] == ["leak2222222", "leak1111111", "leak3333333"]


def test_same_name_under_another_artist_is_another_album_and_unknown_ids_404(login, client):
    login()
    a = to_wayne(client, LEAK1, "Leaks")
    b = edit(client, LEAK2, artist="Drake", artistIds=[DRAKE], album="Leaks")
    assert a["track"]["albumId"] != b["track"]["albumId"]
    # No linked artist: the song's own artist id is the owner.
    c = edit(client, LEAK3, album="Leaks")
    assert c["track"]["albumId"] not in (a["track"]["albumId"], b["track"]["albumId"])
    assert client.get("/api/album/custom:nope-0000000000").status_code == 404


def test_real_albums_are_unaffected(login, client):
    login()
    real = track("real1234567", title="Mona Lisa", artist="Lil Wayne", albumId="MPREb_c5", album="Tha Carter V", artistId=WAYNE)
    picked = to_wayne(client, LEAK1, "Tha Carter V")
    assert picked["track"]["albumId"].startswith("custom:")
    picked = edit(client, LEAK1, album="Tha Carter V", albumId="MPREb_c5")  # a pick from the suggestions
    assert picked["track"]["albumId"] == "MPREb_c5" and picked["albumId"] == "MPREb_c5"
    # Picking a custom suggestion stores the name alone (the id stays derived).
    assert edit(client, LEAK2, album="Mine", albumId="custom:mine-123")["albumId"] is None
    client.put("/api/library/likes", json=real)
    assert client.get("/api/library/likes").json()[0]["albumId"] == "MPREb_c5"
    # A custom album named like a real release of the artist is not shown twice on the artist page.
    to_wayne(client, LEAK3, "Tha Carter V (Deluxe)")
    wayne_page()
    assert client.get(f"/api/artist/{WAYNE}").json()["customAlbums"] == []


def test_artist_page_lists_custom_albums(login, client):
    login()
    to_wayne(client, LEAK1, "Tha Carter V Leaks")
    to_wayne(client, LEAK2, "Tha Carter V Leaks")
    wayne_page()
    body = client.get(f"/api/artist/{WAYNE}").json()
    assert [a["title"] for a in body["customAlbums"]] == ["Tha Carter V Leaks"]
    assert [a["title"] for a in body["albums"]] == ["Tha Carter V", "Tha Carter IV"]
    assert body["customAlbums"][0]["browseId"].startswith("custom:")
    assert catalog.artist_cache.get(WAYNE).custom_albums == []  # never cached


def test_album_suggestions_rank_by_match_then_source(login, client):
    login()
    to_wayne(client, LEAK1, "Tha Carter V Leaks")
    to_wayne(client, LEAK2, "Tha Carter V Leaks")
    wayne_page()
    unofficial_router.listed[WAYNE] = [s.UnofficialRelease(id="9b1d6c8e-0000-4000-8000-000000000000", title="Sorry 4 the Wait")]
    client.put("/api/library/albums", json={"browseId": "MPREb_c3", "title": "Tha Carter III", "artist": "Lil Wayne", "kind": "album"})
    liked = track("liked123456", title="Song", artist="Someone", album="The Carter Collection", albumId="MPREb_other")
    client.put("/api/library/likes", json=liked)

    got = client.get("/api/track-overrides/albums", params={"q": "tha carter v", "artist_ids": WAYNE}).json()
    assert [(g["title"], g["source"], g["match"]) for g in got] == [
        ("Tha Carter V", "artist", 0),
        ("Tha Carter V Leaks", "custom", 1),
    ]
    # Releases stay suggestable after the artist page cache expires (last page served).
    catalog.artist_cache.clear()
    catalog.last_artist_pages[WAYNE] = wayne_page()
    catalog.artist_cache.clear()
    got = client.get("/api/track-overrides/albums", params={"q": "tha carter v", "artist_ids": WAYNE}).json()
    assert [g["source"] for g in got] == ["artist", "custom"]
    wayne_page()
    assert got[1]["trackCount"] == 2 and got[1]["albumId"].startswith("custom:")

    got = client.get("/api/track-overrides/albums", params={"q": "carter", "artist_ids": WAYNE}).json()
    assert [g["source"] for g in got] == ["custom", "artist", "artist", "library", "library"]
    assert {g["title"] for g in got if g["source"] == "library"} == {"Tha Carter III", "The Carter Collection"}

    # Nothing typed: the linked artist's custom albums and releases (unofficial tapes included).
    got = client.get("/api/track-overrides/albums", params={"artist_ids": WAYNE}).json()
    assert [g["source"] for g in got] == ["custom", "artist", "artist", "artist"]
    assert got[-1]["albumId"] == "unofficial:9b1d6c8e-0000-4000-8000-000000000000" and got[-1]["kind"] == "mixtape"

    # A custom album that repeats a real release of the linked artist is not offered.
    edit(client, LEAK3, artist="Lil Wayne", artistIds=[WAYNE], album="Tha Carter IV")
    got = client.get("/api/track-overrides/albums", params={"q": "carter iv", "artist_ids": WAYNE}).json()
    assert [(g["title"], g["source"]) for g in got] == [("Tha Carter IV", "artist")]


def test_bulk_rename_moves_the_whole_album(login, client):
    login()
    to_wayne(client, LEAK1, "Leaks", trackNumber=1)
    old = to_wayne(client, LEAK2, "Leaks", trackNumber=2)["track"]["albumId"]
    client.put(f"/api/track-overrides/album-art/{old}", json={"artworkUrl": NEW_ART})
    client.put("/api/library/albums", json={"browseId": old, "title": "Leaks", "artist": "Lil Wayne", "kind": "album"})
    # Renaming one song moves only that song.
    single = edit(client, LEAK2, album="Other")["track"]["albumId"]
    assert single != old and [t["id"] for t in client.get(f"/api/album/{old}").json()["tracks"]] == ["leak1111111"]
    edit(client, LEAK2, album="Leaks")

    r = client.patch("/api/track-overrides", json={"trackIds": ["leak1111111", "leak2222222"], "album": "Tha Carter V Leaks"})
    assert r.status_code == 200, r.text
    new = {o["track"]["albumId"] for o in r.json()}
    assert len(new) == 1 and old not in new
    new_id = new.pop()
    assert client.get(f"/api/album/{old}").status_code == 404
    page = client.get(f"/api/album/{new_id}").json()
    assert page["title"] == "Tha Carter V Leaks" and [t["id"] for t in page["tracks"]] == ["leak1111111", "leak2222222"]
    assert page["artworkUrl"] == s.proxy_url(NEW_ART)  # the artwork override moved along
    assert [(a["browseId"], a["title"]) for a in client.get("/api/library/albums").json()] == [(new_id, "Tha Carter V Leaks")]
    # Unknown tracks fail the whole batch.
    r = client.patch("/api/track-overrides", json={"trackIds": ["leak1111111", "nope0000000"], "album": "X"})
    assert r.status_code == 404
    assert client.get(f"/api/album/{new_id}").json()["trackCount"] == 2


def test_song_artwork_override_and_validation(login, client):
    login()
    body = edit(client, LEAK1, artworkUrl=NEW_ART)
    assert body["artworkUrl"] == s.proxy_url(NEW_ART) == body["track"]["artworkUrl"]
    assert body["original"]["artworkUrl"] == LEAK1["artworkUrl"]
    assert client.put("/api/track-overrides/leak1111111", json={"artworkUrl": "https://evil.example/x.jpg"}).status_code == 422
    assert client.put("/api/track-overrides/leak1111111", json={"artworkUrl": "/api/img/cover/art-missing.jpg"}).status_code == 422
    # A proxied URL is accepted as is.
    assert edit(client, LEAK1, artworkUrl=s.proxy_url(NEW_ART))["artworkUrl"] == s.proxy_url(NEW_ART)
    client.put("/api/library/likes", json=body["track"])
    assert client.get("/api/library/likes").json()[0]["artworkUrl"] == s.proxy_url(NEW_ART)
    # Reset: the stored original was never touched.
    client.delete("/api/track-overrides/leak1111111")
    assert client.get("/api/library/likes").json()[0]["artworkUrl"] == LEAK1["artworkUrl"]


def test_album_artwork_override_applies_to_album_cards_and_tracks(login, client):
    login()
    t1 = s.Track.model_validate(track("alb11111111", album="Tha Carter V", albumId="MPREb_c5", artistId=WAYNE))
    t2 = s.Track.model_validate(track("alb22222222", album="Tha Carter V", albumId="MPREb_c5", artistId=WAYNE))
    catalog.album_cache.set("MPREb_c5", s.AlbumPage(browse_id="MPREb_c5", title="Tha Carter V", artist="Lil Wayne",
                                                    artwork_url=REAL_ART, tracks=[t1, t2]))
    wayne_page()
    client.put("/api/library/albums", json={"browseId": "MPREb_c5", "title": "Tha Carter V", "artist": "Lil Wayne", "kind": "album", "artworkUrl": REAL_ART})
    edit(client, t2.model_dump(by_alias=True), artworkUrl="https://i.ytimg.com/vi/own/hq.jpg")  # its own art wins

    r = client.put("/api/track-overrides/album-art/MPREb_c5", json={"artworkUrl": NEW_ART})
    assert r.status_code == 200 and r.json()["originalArtworkUrl"] == REAL_ART
    page = client.get("/api/album/MPREb_c5").json()
    assert page["artworkUrl"] == s.proxy_url(NEW_ART)
    assert [t["artworkUrl"] for t in page["tracks"]] == [s.proxy_url(NEW_ART), s.proxy_url("https://i.ytimg.com/vi/own/hq.jpg")]
    assert client.get(f"/api/artist/{WAYNE}").json()["albums"][0]["artworkUrl"] == s.proxy_url(NEW_ART)
    assert client.get("/api/library/albums").json()[0]["artworkUrl"] == s.proxy_url(NEW_ART)
    # A never-stored song sent back as served keeps its original art in the database.
    client.put("/api/library/likes", json=page["tracks"][0])
    assert client.get("/api/library/likes").json()[0]["artworkUrl"] == s.proxy_url(NEW_ART)
    stored = client.get("/api/track-overrides/alb11111111").json()["original"]
    assert stored["artworkUrl"] == REAL_ART  # the album's art before the override
    client.delete("/api/track-overrides/album-art/MPREb_c5")
    assert client.get("/api/library/likes").json()[0]["artworkUrl"] == REAL_ART
    assert client.get("/api/album/MPREb_c5").json()["artworkUrl"] == REAL_ART
    assert catalog.album_cache.get("MPREb_c5").artwork_url == REAL_ART


def test_artwork_upload_validation_and_cleanup(login, client):
    login()
    assert client.post("/api/track-overrides/artwork/upload", files={"file": ("x.gif", b"GIF89a....", "image/gif")}).status_code == 415
    big = PNG + b"\0" * (5 * 1024 * 1024)
    assert client.post("/api/track-overrides/artwork/upload", files={"file": ("x.png", big, "image/png")}).status_code == 413
    r = client.post("/api/track-overrides/artwork/upload", files={"file": ("x.png", PNG, "image/png")})
    url = r.json()["url"]
    assert url.startswith("/api/img/cover/art-") and url.endswith(".png")
    path = settings.covers_dir / url.rsplit("/", 1)[1]
    assert client.get(url).content == PNG
    edit(client, LEAK1, artworkUrl=url)
    client.put("/api/track-overrides/album-art/MPREb_x", json={"artworkUrl": url})  # shared by an album
    client.delete("/api/track-overrides/leak1111111")
    assert path.is_file()  # the album still uses it
    client.delete("/api/track-overrides/album-art/MPREb_x")
    assert not path.is_file()


def test_artwork_suggestions_sources(login, client, monkeypatch):
    login()
    calls = {"spotify": 0, "apple": 0}

    async def sp_search(query):
        calls["spotify"] += 1
        return {"tracks": [{"art": "https://i.scdn.co/image/sp1", "album": "Sp Album", "title": "Leak One"}],
                "albums": [{"art": "https://i.scdn.co/image/sp2", "title": "Sp Album"}], "artists": []}

    async def apple_get(path, params=None):
        calls["apple"] += 1
        return {"results": [{"artworkUrl100": "https://is1-ssl.mzstatic.com/a/100x100bb.jpg", "collectionName": "Ap"}]}

    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "search", sp_search)
    monkeypatch.setattr(itunes, "_get", apple_get)
    to_wayne(client, LEAK1, "Leaks")
    wayne_page()
    got = client.get("/api/track-overrides/artwork", params={"track_id": "leak1111111"}).json()
    sources = [g["source"] for g in got]
    assert sources[0] == "original" and got[0]["url"] == LEAK1["artworkUrl"]
    assert {"spotify", "apple", "youtube"} <= set(sources)
    assert s.proxy_url("https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg") in [g["url"] for g in got]
    assert s.proxy_url("https://i.ytimg.com/vi/leak1111111/maxresdefault.jpg") in [g["url"] for g in got]
    assert calls == {"spotify": 1, "apple": 1}
    client.get("/api/track-overrides/artwork", params={"track_id": "leak1111111"})
    assert calls == {"spotify": 1, "apple": 1}  # cached
    album_id = client.get("/api/track-overrides/leak1111111").json()["track"]["albumId"]
    got = client.get("/api/track-overrides/artwork", params={"album_id": album_id}).json()
    assert got[0] == {"url": LEAK1["artworkUrl"], "label": "Original", "source": "original"}


def test_artwork_suggestions_more(login, client, monkeypatch):
    login()
    seen = {"limits": [], "spotify": 0}

    async def sp_search(query):
        seen["spotify"] += 1
        return {"tracks": [{"art": f"https://i.scdn.co/image/t{i}", "album": f"T{i}", "title": "x"} for i in range(10)],
                "albums": [{"art": f"https://i.scdn.co/image/a{i}", "title": f"A{i}"} for i in range(10)], "artists": []}

    async def apple_get(path, params=None):
        seen["limits"].append(params["limit"])
        n = params["limit"]
        return {"results": [{"artworkUrl100": f"https://is1-ssl.mzstatic.com/{params['entity']}{i}/100x100bb.jpg",
                             "collectionName": f"Ap{i}"} for i in range(n)]}

    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "search", sp_search)
    monkeypatch.setattr(itunes, "_get", apple_get)
    to_wayne(client, LEAK1, "Leaks")
    wayne_page()
    q = {"track_id": "leak1111111"}
    base = client.get("/api/track-overrides/artwork", params=q).json()
    more = client.get("/api/track-overrides/artwork", params={**q, "more": 1}).json()
    count = lambda rows, src: sum(r["source"] == src for r in rows)  # noqa: E731
    assert count(base, "spotify") == 3 and count(base, "apple") == 3
    assert count(more, "spotify") == 12 and count(more, "apple") == 12
    assert len(more) > len(base) and [m["url"] for m in more[:len(base) - 6]] == [b["url"] for b in base[:len(base) - 6]]
    assert seen["limits"] == [4, 15, 15] and seen["spotify"] == 2
    client.get("/api/track-overrides/artwork", params={**q, "more": 1})
    assert seen["limits"] == [4, 15, 15] and seen["spotify"] == 2  # both caches hold


def test_artwork_free_search(login, client, monkeypatch):
    login()
    seen = {"spotify": 0, "apple": []}

    async def sp_search(query):
        seen["spotify"] += 1
        return {"tracks": [{"art": "https://i.scdn.co/image/a0", "album": "Yandhi", "title": "x", "artist": "Ye"}],
                "albums": [{"art": "https://i.scdn.co/image/a0", "title": "Yandhi", "artist": "Ye"},
                           {"art": "https://i.scdn.co/image/a1", "title": "Other", "artist": ""}], "artists": []}

    async def apple_get(path, params=None):
        seen["apple"].append((params["entity"], params["limit"]))
        return {"results": [{"artworkUrl100": f"https://is1-ssl.mzstatic.com/{params['entity']}{i}/100x100bb.jpg",
                             "collectionName": f"Ap{i}", "artistName": "Ye"} for i in range(params["limit"])]}

    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "search", sp_search)
    monkeypatch.setattr(itunes, "_get", apple_get)
    monkeypatch.setattr(genius, "_get", lambda *a, **k: _empty())  # SoundCloud: conftest refuses
    url = "/api/track-overrides/artwork/search"
    assert client.get(url, params={"q": "y"}).status_code == 422
    assert client.get(url, params={"q": "x" * 201}).status_code == 422
    got = client.get(url, params={"q": "Yandhi  cover"}).json()
    urls = [g["url"] for g in got]
    assert len(urls) == len(set(urls)) and len(got) == 27
    sp = [g for g in got if g["source"] == "spotify"]
    assert [g["label"] for g in sp] == ["Yandhi \u00b7 Ye", "Other"]
    assert any(g["source"] == "apple" and g["label"] == "Ap0 \u00b7 Ye" for g in got)
    assert seen["apple"] == [("album", 15), ("song", 10)]
    client.get(url, params={"q": "yandhi cover"})
    assert seen["spotify"] == 1 and len(seen["apple"]) == 2  # cached by normalized text

    async def boom(query):
        raise RuntimeError("down")

    monkeypatch.setattr(spc, "search", boom)
    got = client.get(url, params={"q": "Another thing"}).json()
    assert got and all(g["source"] == "apple" for g in got)


async def _empty():
    return {}


def test_artwork_free_search_fan_art(login, client, monkeypatch):
    """Unreleased albums: SoundCloud sets (most liked first) and Genius albums supply the fan art,
    results naming every searched word lead, and identical images appear once."""
    login()
    calls = {"sc": [], "genius": 0}
    fan = "https://i1.sndcdn.com/artworks-fan-large.jpg"

    async def sp_search(query):
        return {"albums": [{"art": "https://i.scdn.co/image/off", "title": "Yebo", "artist": "Someone"}],
                "tracks": [], "artists": []}

    async def apple_get(path, params=None):
        return {"results": []}

    async def sc_search(kind, query, limit=20):
        calls["sc"].append(kind)
        if kind == "playlists":
            return [{"title": "YEBU", "user": {"username": "few"}, "likes_count": 2,
                     "artwork_url": "https://i1.sndcdn.com/artworks-few-large.jpg"},
                    {"title": "YEBU", "user": {"username": "Kanye West"}, "likes_count": 900, "artwork_url": fan},
                    {"title": "Yebu", "user": {"username": "x"}, "artwork_url": None,
                     "tracks": [{"artwork_url": "https://i1.sndcdn.com/artworks-inner-large.jpg"}]},
                    {"title": "Empty", "user": {"username": "y"}, "artwork_url": None}]
        return [{"title": "So Soon - Kanye West / YEBU", "user": {"username": "z"}, "artwork_url": fan}]

    async def genius_get(client_, path, params=None):
        calls["genius"] += 1
        assert path == "search/album"
        cover = lambda h: {"cover_art_url": h, "name": "YEBU", "primary_artist_names": "Kanye West"}  # noqa: E731
        return {"sections": [{"hits": [
            {"result": cover("https://images.genius.com/abc.1000x1000x1.png")},
            {"result": cover("https://images.genius.com/small.300x300x1.png")},
            {"result": cover("https://assets.genius.com/images/default_cover_image.png")}]}]}

    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "search", sp_search)
    monkeypatch.setattr(itunes, "_get", apple_get)
    monkeypatch.setattr(sc, "search_raw", sc_search)
    monkeypatch.setattr(genius, "_get", genius_get)
    url = "/api/track-overrides/artwork/search"
    got = client.get(url, params={"q": "Yebu"}).json()
    sources = [g["source"] for g in got]
    assert sources[-1] == "spotify" and "Yebo" in got[-1]["label"]  # no searched word: last
    soundcloud = [g for g in got if g["source"] == "soundcloud"]
    assert [g["label"] for g in soundcloud] == ["YEBU \u00b7 Kanye West", "YEBU \u00b7 few", "Yebu \u00b7 x"]
    assert "t500x500" in soundcloud[0]["url"] and "inner-t500x500" in soundcloud[2]["url"]
    assert len({g["url"] for g in got}) == len(got)  # the track reusing the set's art is dropped
    assert [g["label"] for g in got if g["source"] == "genius"] == ["YEBU \u00b7 Kanye West"]
    assert got[0]["source"] == "soundcloud" and got[1]["source"] == "genius"
    client.get(url, params={"q": "yebu"})
    assert calls == {"sc": ["playlists", "tracks"], "genius": 1}  # cached by normalized text

    async def sc_down(kind, query, limit=20):
        raise sc.SoundCloudError("down")

    monkeypatch.setattr(sc, "search_raw", sc_down)
    got = client.get(url, params={"q": "something else"}).json()
    assert {g["source"] for g in got} == {"spotify", "genius"}
