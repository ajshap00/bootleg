"""Official catalog (Spotify first, Apple fallback) merged into YT Music album and artist pages,
resolve-on-play for catalog tracks, and the small artist-page fixes (MusicBrainz aliases, edition twins)."""
import asyncio
import dataclasses

import httpx
import pytest

from app import catalog_merge as cm
from app import itunes
from app import schemas as s
from app import spotify_catalog as spc
from app import youtube_service as yt
from app.unofficial_match import pick_artist

REAL_ENABLED = spc.enabled  # conftest replaces it per test

# ---------------------------------------------------------------- fakes

COLE = "spAAAAAAAAAAAAAAAAAAAA"  # Spotify artist id
FOUR = "4yeoAAAAAAAAAAAAAAAAAA"  # Spotify album id
VIEWS = "viewsAAAAAAAAAAAAAAAAA"
TITLES = ["For Whom The Bell Tolls", "Immortal", "Deja Vu"]


def _sp_track(i, title, album_id=FOUR, isrc=None):
    t = {"id": f"t{i}".ljust(22, "x"), "name": title, "artists": [{"id": COLE, "name": "J. Cole"}],
         "disc_number": 1, "track_number": i, "duration_ms": 200_000 + i * 1000, "explicit": True}
    if isrc:
        t["external_ids"] = {"isrc": isrc}
        t["album"] = {"id": album_id, "name": "4 Your Eyez Only"}
    return t


def _sp_album(album_id, name, year, tracks=10, kind="album"):
    return {"id": album_id, "name": name, "album_type": kind, "total_tracks": tracks, "release_date": f"{year}-12-09",
            "artists": [{"id": COLE, "name": "J. Cole"}], "images": [{"url": "https://i.scdn.co/image/x", "width": 640}]}


class FakeSpotify:
    def __init__(self, albums=None):
        self.calls = []
        self.albums = albums or [_sp_album(FOUR, "4 Your Eyez Only", 2016), _sp_album(VIEWS, "Views", 2016, 20)]

    async def get(self, path, params=None):
        self.calls.append(path)
        if path == "search":
            return {"artists": {"items": [{"id": COLE, "name": "J. Cole"}, {"id": "x" * 22, "name": "J Cole Tribute"}]}}
        if path == f"artists/{COLE}/albums":
            off = params.get("offset", 0)
            return {"total": len(self.albums), "items": self.albums[off:off + 10]}
        if path == f"albums/{FOUR}":
            return {**_sp_album(FOUR, "4 Your Eyez Only", 2016),
                    "tracks": {"items": [_sp_track(i + 1, t) for i, t in enumerate(TITLES)], "next": None}}
        if path == f"albums/{VIEWS}":
            return {**_sp_album(VIEWS, "Views", 2016, 2),
                    "tracks": {"items": [_sp_track(1, "Keep the Family Close", VIEWS), _sp_track(2, "9", VIEWS)], "next": None}}
        if path.startswith("tracks/"):
            return _sp_track(2, "Immortal", isrc="USQX91602345")
        raise AssertionError(path)


@pytest.fixture()
def spotify(monkeypatch):
    fake = FakeSpotify()
    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "_get", fake.get)
    return fake


def _ytm_track(video_id, title):
    return {"videoId": video_id, "title": title, "artists": [{"name": "J. Cole", "id": "UCcole"}],
            "duration_seconds": 201, "videoType": "MUSIC_VIDEO_TYPE_ATV", "isExplicit": True}


class AlbumYTM:
    """4 Your Eyez Only as a region-blocked YT album: one playable track of three."""

    def get_album(self, browse_id):
        return {"title": "4 Your Eyez Only", "type": "Album", "year": "2016", "trackCount": 3,
                "artists": [{"name": "J. Cole", "id": "UCcole"}], "thumbnails": [],
                "tracks": [_ytm_track("vidDejaVu01", "Deja Vu"), {"title": "Immortal", "videoId": None}]}


# ---------------------------------------------------------------- pure rules

def test_same_album_rules():
    assert cm.same_album("Take Care (Deluxe)", "Take Care (Deluxe Version)")
    assert cm.same_album("Black Panther: The Album", "Black Panther The Album Music From And Inspired By")
    assert cm.same_album("good kid, m.A.A.d city", "good kid, m.A.A.d. city")
    assert not cm.same_album("DAMN.", "DAMN. COLLECTORS EDITION.")
    assert not cm.same_album("KOD", "KODAK")


def _row(i, title, year="2016", kind="album", tracks=12, explicit=None, cleaned=False):
    return {"id": f"spotify:{i}", "title": title, "artist": "A", "artistId": "a", "year": year,
            "explicit": explicit, "cleaned": cleaned, "trackCount": tracks, "art": None, "kind": kind}


def test_missing_albums_adds_hidden_studio_albums_only():
    rows = [_row(1, "Views"), _row(2, "DAMN."), _row(3, "Take Care (Deluxe Version)", "2011"),
            _row(4, "Scary Hours 2", kind="ep", tracks=3), _row(5, "Hotline Bling", kind="single", tracks=1),
            _row(6, "Black Panther: The Album", "2018"), _row(7, "Views", cleaned=True), _row(8, "Tiny", tracks=3)]
    shown = ["Take Care (Deluxe)", "DAMN. COLLECTORS EDITION.", "Black Panther The Album Music From And Inspired By"]
    added = cm.missing_albums(rows, shown)
    assert [(a.browse_id, a.title) for a in added] == [("spotify:1", "Views"), ("spotify:2", "DAMN.")]


def test_pick_album_prefers_clean_only_when_yt_is_clean():
    rows = [_row("e", "KOD", "2018", explicit=True), _row("c", "KOD", "2018", cleaned=True), _row("old", "KOD", "2010")]
    assert cm.pick_album(rows, "KOD", "2018", None)["id"] == "spotify:e"
    assert cm.pick_album(rows, "KOD", "2018", False)["id"] == "spotify:c"
    assert cm.pick_album(rows, "KOD", "2019", True)["id"] == "spotify:e"  # year within 1
    assert cm.pick_album(rows, "Other", "2018", None) is None


def test_edition_twins_collapse_but_plain_and_deluxe_stay():
    items = [{"title": "Take Care (Deluxe)", "year": "2011"}, {"title": "Take Care (Deluxe Version)", "year": "2011", "isExplicit": True},
             {"title": "good kid", "year": "2012"}, {"title": "good kid (Deluxe)", "year": "2012"}]
    assert [i["title"] for i in yt._collapse_editions(items)] == ["Take Care (Deluxe Version)", "good kid", "good kid (Deluxe)"]


def test_musicbrainz_alias_finds_renamed_artist():
    cands = [{"id": "ye", "name": "Ye", "score": 100, "aliases": ["Kanye West", "Kanye"]},
             {"id": "band", "name": "Kanye West Tribute Band", "score": 78, "aliases": []}]
    assert pick_artist("Kanye West", cands) == "ye"
    # An exact name beats an alias of someone else.
    cands.append({"id": "kw", "name": "Kanye West", "score": 95, "aliases": []})
    assert pick_artist("Kanye West", cands) == "kw"


# ---------------------------------------------------------------- album pages

def test_album_page_shows_full_catalog_tracklist(login, client, monkeypatch, spotify):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: AlbumYTM())
    body = client.get("/api/album/MPREb_4yeoA").json()
    assert [t["title"] for t in body["tracks"]] == TITLES
    ids = [t["id"] for t in body["tracks"]]
    assert ids[2] == "vidDejaVu01"  # the track YT has keeps its YT id
    assert ids[0].startswith("spotify:") and ids[1].startswith("spotify:")
    missing = body["tracks"][1]
    assert missing["source"] == "spotify" and missing["albumId"] == "MPREb_4yeoA" and missing["explicit"] is True
    assert body["trackCount"] == 3 and body["duration"] > 600


def test_album_falls_back_to_apple_when_spotify_fails(login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: AlbumYTM())
    monkeypatch.setattr(spc, "enabled", lambda: True)

    async def down(path, params=None):
        raise spc.SpotifyError("503")

    async def apple(path, params):
        if path == "search":
            return {"results": [{"artistId": 7, "artistName": "J. Cole"}]}
        if params.get("entity") == "album":
            return {"results": [{"wrapperType": "collection", "collectionId": 44, "collectionName": "4 Your Eyez Only",
                                 "artistId": 7, "artistName": "J. Cole", "releaseDate": "2016-12-09T00:00:00Z",
                                 "collectionExplicitness": "explicit", "trackCount": 3}]}
        return {"results": [
            {"wrapperType": "collection", "collectionId": 44, "collectionName": "4 Your Eyez Only", "artistId": 7},
            *({"wrapperType": "track", "kind": "song", "trackId": 100 + i, "trackName": t, "artistName": "J. Cole",
               "collectionId": 44, "discNumber": 1, "trackNumber": i + 1, "trackTimeMillis": 200_000,
               "trackExplicitness": "explicit"} for i, t in enumerate(TITLES)),
        ]}

    monkeypatch.setattr(spc, "_get", down)
    monkeypatch.setattr(itunes, "_get", apple)
    body = client.get("/api/album/MPREb_4yeoB").json()
    assert [t["id"] for t in body["tracks"]] == ["itunes:100", "itunes:101", "vidDejaVu01"]
    assert body["tracks"][0]["source"] == "itunes"


def test_slow_catalog_does_not_block_album_page(login, client, monkeypatch):
    import time

    from app.routers import catalog

    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: AlbumYTM())
    monkeypatch.setattr(spc, "enabled", lambda: True)

    async def slow(path, params=None):
        await asyncio.sleep(5)

    monkeypatch.setattr(spc, "_get", slow)
    monkeypatch.setattr(catalog, "ALBUM_CATALOG_WAIT", 0.05)
    monkeypatch.setattr(catalog, "ALBUM_INCOMPLETE_WAIT", 0.1)
    started = time.monotonic()
    body = client.get("/api/album/MPREb_4yeoC").json()
    assert time.monotonic() - started < 2
    assert [t["id"] for t in body["tracks"]] == ["vidDejaVu01"]  # YT only, cached briefly
    exp, _ = catalog.album_cache._items["MPREb_4yeoC"]
    assert exp - time.monotonic() <= catalog.DEGRADED_TTL


def test_catalog_only_album_page(login, client, spotify):
    login()
    body = client.get(f"/api/album/spotify:{VIEWS}").json()
    assert body["title"] == "Views" and body["browseId"] == f"spotify:{VIEWS}"
    assert [t["title"] for t in body["tracks"]] == ["Keep the Family Close", "9"]
    assert all(t["id"].startswith("spotify:") and t["albumId"] == f"spotify:{VIEWS}" for t in body["tracks"])


# ---------------------------------------------------------------- artist pages

class ArtistYTM:
    def get_artist(self, browse_id):
        return {"name": "J. Cole",
                "albums": {"results": [{"browseId": "MPREb_4yeoD", "title": "4 Your Eyez Only", "year": "2016", "thumbnails": []}]},
                "singles": {"results": []}}


def test_artist_page_adds_hidden_albums_and_maps_shown_ones(login, client, monkeypatch, spotify):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: ArtistYTM())
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda *_a, **_k: [])
    monkeypatch.setattr(yt, "_artist_songs_blocking", lambda _id: [])
    body = client.get("/api/artist/UCcoleA").json()
    assert [(a["browseId"], a["title"]) for a in body["albums"]] == [
        ("MPREb_4yeoD", "4 Your Eyez Only"), (f"spotify:{VIEWS}", "Views")]
    # The album page then needs no artist lookup, and the catalog-only album links back here.
    monkeypatch.setattr(yt, "_ytmusic", lambda: AlbumYTM())
    spotify.calls.clear()
    client.get("/api/album/MPREb_4yeoD")
    assert spotify.calls == [f"albums/{FOUR}"]
    from app.routers import catalog

    catalog.album_cache.clear()  # an earlier test opened this album before any artist page listed it
    assert client.get(f"/api/album/spotify:{VIEWS}").json()["artistId"] == "UCcoleA"


# ---------------------------------------------------------------- resolve on play

def test_catalog_track_resolves_with_isrc(login, client, monkeypatch, spotify):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: AlbumYTM())
    track_id = client.get("/api/album/MPREb_4yeoE").json()["tracks"][1]["id"]
    queries = []

    async def songs(q):
        queries.append(q)
        if q == "USQX91602345":
            return [s.Track(id="vidImmortal", video_id="vidImmortal", source="ytmusic", title="Immortal",
                            original_title="Immortal", artist="J. Cole", duration=202)]
        return []

    monkeypatch.setattr(yt, "search_songs", songs)
    r = client.get(f"/api/resolve/{track_id}")
    assert r.status_code == 200, r.text
    assert r.json()["videoId"] == "vidImmortal"
    assert queries[0] == "USQX91602345"  # ISRC first


def test_unknown_resolve_id_is_404(login, client):
    login()
    assert client.get("/api/resolve/spotify:h:0123456789abcdef").status_code == 404
    assert client.get("/api/resolve/abc").status_code == 404


# ---------------------------------------------------------------- Spotify client

def test_spotify_token_refresh_and_retry_after(monkeypatch):
    monkeypatch.setattr(spc, "settings", dataclasses.replace(spc.settings, spotify_client_id="id", spotify_client_secret="sec"))
    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "_paused_until", 0.0)
    spc._token.update(value=None, expires=0.0)
    seen = {"tokens": 0, "api": 0}

    def handler(request):
        if request.url.host == "accounts.spotify.com":
            seen["tokens"] += 1
            return httpx.Response(200, json={"access_token": f"tok{seen['tokens']}", "expires_in": 3600})
        seen["api"] += 1
        assert request.url.params["market"] == "US"
        if seen["api"] == 1:
            return httpx.Response(401)
        if seen["api"] == 2:
            assert request.headers["Authorization"] == "Bearer tok2"
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(200, json={"ok": True})

    async def run():
        state = {"loop": asyncio.get_running_loop(), "http": httpx.AsyncClient(transport=httpx.MockTransport(handler)),
                 "sem": asyncio.Semaphore(4), "lock": asyncio.Lock()}
        monkeypatch.setattr(spc, "_loop_state", lambda: state)
        return await spc._get("albums/x")

    assert asyncio.run(run()) == {"ok": True}
    assert seen == {"tokens": 2, "api": 3}
    spc._token.update(value=None, expires=0.0)


def test_spotify_unconfigured_fails_fast(monkeypatch):
    monkeypatch.setattr(spc, "settings", dataclasses.replace(spc.settings, spotify_client_id="", spotify_client_secret=""))
    monkeypatch.setattr(spc, "enabled", REAL_ENABLED)
    with pytest.raises(spc.SpotifyError):
        asyncio.run(spc._get("search"))


def test_cold_incomplete_album_waits_for_catalog(login, client, monkeypatch, spotify):
    """YT counts 3 tracks but lists 1: a first (cold) open waits past the short budget for the catalog."""
    from app.routers import catalog

    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: AlbumYTM())
    monkeypatch.setattr(catalog, "ALBUM_CATALOG_WAIT", 0.01)
    real = spotify.get

    async def slowish(path, params=None):
        await asyncio.sleep(0.05)
        return await real(path, params)

    monkeypatch.setattr(spc, "_get", slowish)
    body = client.get("/api/album/MPREb_4yeoF").json()
    assert len(body["tracks"]) == 3


def test_numbered_parts_never_swap():
    page = s.AlbumPage(browse_id="MPREb_x", title="4 Your Eyez Only", artist="J. Cole", tracks=[
        s.Track(id="vidPt2", video_id="vidPt2", source="ytmusic", title="She's Mine Pt. 2", original_title="", artist="J. Cole")])
    cat = {"album": {"art": None}, "tracks": [
        {"id": "spotify:p1", "title": "She's Mine Pt. 1", "artist": "J. Cole", "duration": 1},
        {"id": "spotify:p2", "title": "She's Mine Pt. 2", "artist": "J. Cole", "duration": 1},
        {"id": "spotify:x", "title": "Change", "artist": "J. Cole", "duration": 1}]}
    assert [t.id for t in cm.merge_tracks(page, cat).tracks] == ["spotify:p1", "vidPt2", "spotify:x"]


def test_wrong_album_pick_keeps_yt_page():
    page = s.AlbumPage(browse_id="MPREb_y", title="X", tracks=[
        s.Track(id="v1", video_id="v1", source="ytmusic", title="Nothing Alike", original_title="", artist="A")])
    cat = {"album": {"art": None}, "tracks": [{"id": f"spotify:{i}", "title": f"Song {i}", "artist": "A"} for i in range(3)]}
    assert cm.merge_tracks(page, cat) is page


def test_sequels_are_different_albums():
    assert not cm.same_album("Tha Carter", "Tha Carter III")
    assert not cm.same_album("Culture", "Culture II")
    assert not cm.same_album("The Come Up", "The Come Up Vol. 2")


def test_catalog_only_album_502_when_provider_down(login, client, monkeypatch):
    login()
    monkeypatch.setattr(spc, "enabled", lambda: True)

    async def down(path, params=None):
        raise spc.SpotifyError("503")

    monkeypatch.setattr(spc, "_get", down)
    assert client.get("/api/album/spotify:downAAAAAAAAAAAAAAAAAA").status_code == 502


def test_resolve_prefers_clean_upload_over_dance_video():
    """Live candidates for J. Cole "Change" (2026-11-23): a fan dance video ranked first."""
    from app import spotify_match as sm

    row = sm.CsvRow("Change", "J. Cole", "4 Your Eyez Only", 331.48, "QMJMT1601086")

    def up(title, artist, d):
        return s.Track(id=title[:11], video_id=title[:11], source="youtube", title="Change", original_title=title,
                       artist=artist, duration=d)

    cands = [up("J. Cole - Change [Dance Freestyle] | Simplyjustken", "J. Cole", 333),
             up("J. Cole - Change (Official Audio)", "J. Cole", 332), up("J.Cole - Change (432hz)", "J.Cole", 333)]
    assert cm.pick_playable(row, cands, 0.7).original_title == "J. Cole - Change (Official Audio)"
    assert cm.pick_playable(row, [up("Changed", "Geoffrey Golden", 351)], 0.7) is None


def _vid(vid, title, original, artist, d, views, source="youtube", labels=()):
    return s.Track(id=vid, video_id=vid, source=source, title=title, original_title=original, artist=artist,
                   duration=d, views=views, labels=list(labels))


# Cached candidates for J. Cole "Change" (not on YouTube Music), as stored 2026-11-25.
_CHANGE = [
    _vid("8caWsL3gpRo", "Change [Dance Freestyle]", "J. Cole - Change [Dance Freestyle] | Simplyjustken", "J. Cole",
         333, 30),
    _vid("9bRueEUrVfQ", "j cole", "change — j cole", "change", 332, 2),
    _vid("w3YSv--Axtk", "J. Cole", "Change - J. Cole", "Change", 337, 8),
    _vid("_D_R4W0wrT0", "Change 中英字幕", "J.Cole - Change 中英字幕", "J.Cole", 333, 46),
    _vid("cZ0BEJricd8", "J.Cole Change", "J.Cole Change Official Audio", "⠀Kal", 332, 1_800_000, labels=["official"]),
]


def test_resolve_prefers_popular_upload_when_no_official_song():
    """A 2-view rip lost to nothing; the million-view upload credits the artist in its title only."""
    from app import spotify_match as sm

    row = sm.CsvRow("Change", "J. Cole", "4 Your Eyez Only", 331.48, "QMJMT1601086")
    by_id = {t.video_id: t for t in _CHANGE}
    assert sm.score_match(row, by_id["cZ0BEJricd8"]) >= 0.7
    assert sm.score_match(row, by_id["9bRueEUrVfQ"]) >= 0.7  # still acceptable, just less popular
    assert cm.pick_playable(row, _CHANGE, 0.7).video_id == "cZ0BEJricd8"
    # Equal extra words: the official song wins over a million-view upload, whatever its views.
    song = _vid("songAAAAAAA", "Change", "Change", "J. Cole", 338, None, source="ytmusic")
    assert sm.score_match(row, song) < sm.score_match(row, by_id["cZ0BEJricd8"])  # tier decides, not score
    assert cm.pick_playable(row, [*_CHANGE, song], 0.7).video_id == "songAAAAAAA"
    # An exact score tie keeps the popular upload ahead in the ranking (top-5 cut).
    assert sm.rank(row, [by_id["9bRueEUrVfQ"], by_id["cZ0BEJricd8"]])[0][0].video_id == "cZ0BEJricd8"


def test_artist_in_upload_title_needs_the_whole_name():
    from app import spotify_match as sm

    row = sm.CsvRow("Change", "J. Cole", None, 331.48)
    other = _vid("xxxxxxxxxxx", "Cole Change", "Cole Change", "Kal", 332, 10)
    assert sm.score_match(row, other) < 0.7
    # Official songs keep the existing artist rules.
    song = _vid("yyyyyyyyyyy", "J.Cole Change", "J.Cole Change", "Kal", 332, None, source="ytmusic")
    assert sm.score_match(row, song) < 0.7


@pytest.mark.parametrize("title", [
    "Change (@432hz)", "J. Cole - Change 432 Hz", "Change 432hz", "Change (slowed + reverb)", "Change slowed + reverb",
    "J. Cole - Change (Reverb)", "Change (Sped Up)", "Change sped up", "Change (Nightcore)", "Change nightcore",
    "Change (8D Audio)", "Change 8D Audio", "J. Cole - Change 8D", "Change (Bass Boosted)", "Change bass boosted",
    "J. Cole - Change bass boost",
])
def test_altered_audio_uploads_are_penalized(title):
    from app import spotify_match as sm

    row = sm.CsvRow("Change", "J. Cole", None, 331.48)
    clean = _vid("cleanAAAAAA", "Change", "J. Cole - Change", "J. Cole", 332, 10)
    altered = _vid("altAAAAAAAA", title, title, "J. Cole", 332, 5_000_000)
    assert sm.score_match(row, altered) < 0.7
    assert cm.pick_playable(row, [clean, altered], 0.7).video_id == "cleanAAAAAA"


def test_altered_audio_source_title_is_not_penalized():
    from app import spotify_match as sm

    row = sm.CsvRow("Change (432hz)", "J. Cole", None, 331.48)
    assert sm.score_match(row, _vid("altAAAAAAAA", "Change (432hz)", "Change (432hz)", "J. Cole", 332, 5)) >= 0.7


def test_quality_tier_is_coarse():
    from app import spotify_match as sm

    tier = lambda views, source="youtube": sm.quality_tier(_vid("x", "t", "t", "a", 1, views, source))  # noqa: E731
    assert tier(None) == tier(0) == tier(2) == tier(8) == 0
    assert tier(None) <= min(tier(1), tier(30), tier(1_800_000))
    assert tier(30) < tier(129) < tier(1_800_000)
    assert tier(None, "ytmusic") > tier(10**12)


def test_album_summary_maps_unknown_catalog_kinds_to_album():
    from app import catalog_merge as cm

    row = {"id": "spotify:x", "title": "Best Of", "artist": "A", "kind": "compilation"}
    assert cm.album_summary(row).kind == "album"


def test_resolve_miss_is_remembered(login, client, monkeypatch):
    """"No match" is not re-searched on the next request (each Range request of a `spotify:`
    stream resolves again); a changed title searches again; a failed search sticks only briefly."""
    from app import spotify_match as sm
    from app.routers import imports

    login()
    row = {"title": "Song", "failed": False}
    searches = []

    async def source(track_id):
        return sm.CsvRow(row["title"], "Artist", None, 200)

    async def cascade(r, mode):
        searches.append(r.title)
        return imports.MatchResult(), row["failed"]

    monkeypatch.setattr(imports, "resolve_source", source)
    monkeypatch.setattr(imports, "cascade", cascade)
    for _ in range(3):
        assert client.get("/api/resolve/itunes:123").status_code == 404
    assert searches == ["Song"]
    row["title"] = "Song (fixed in Edit Details)"
    assert client.get("/api/resolve/itunes:123").status_code == 404
    assert searches == ["Song", "Song (fixed in Edit Details)"]

    row["title"], row["failed"] = "Other", True
    client.get("/api/resolve/itunes:123")
    key = next(k for k in imports._match_misses if "other" in k)
    assert imports._match_misses[key] - __import__("time").monotonic() <= imports.MISS_FAILED_TTL
    imports._match_misses[key] = 0.0  # expired
    client.get("/api/resolve/itunes:123")
    assert searches[-2:] == ["Other", "Other"]
