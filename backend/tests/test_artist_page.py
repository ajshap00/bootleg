"""Artist pages for ids that YT Music search lists as artists but are plain channels."""
from app import youtube_service as yt


class FakeYTM:
    def __init__(self, user):
        self.user = user

    def get_artist(self, browse_id):
        raise KeyError("musicImmersiveHeaderRenderer")  # what ytmusicapi raises on a user-channel layout

    def get_user(self, browse_id):
        if self.user is None:
            raise KeyError("header")
        return self.user


CHANNEL = {
    "name": "Glorb",
    "videos": {
        "browseId": "UCglorb",
        "results": [
            {
                "title": "Lil Wayne - No Worries (rebassed)",
                "videoId": "pbnKpVNQMbU",
                "artists": [{"name": "Glorb", "id": "UCglorb"}],
                "thumbnails": [{"url": "https://i.ytimg.com/vi/pbnKpVNQMbU/hqdefault.jpg", "width": 400, "height": 225}],
            }
        ],
    },
}


def test_channel_id_falls_back_to_channel_page(login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: FakeYTM(CHANNEL))
    r = client.get("/api/artist/UCglorb")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "Glorb"
    assert [t["videoId"] for t in body["fromYoutube"]] == ["pbnKpVNQMbU"]
    assert body["topSongs"] == [] and body["albums"] == []


def test_unparseable_non_artist_is_404_not_502(login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: FakeYTM(None))
    r = client.get("/api/artist/UCnothing")
    assert r.status_code == 404, r.text
    assert r.json()["error"] == "not_an_artist"


# ---------------------------------------------------------------- full album / singles lists

def _rel(n, year, **extra):
    return {"browseId": f"MPREb_{n}", "title": f"Album {n}", "year": str(year), "thumbnails": [], **extra}


# The page shows 10 albums; YT Music's full grid has 16 but lacks one of those 10 (J. Cole's
# grid omits "4 Your Eyez Only", which his artist page shows).
PAGE_ALBUMS = [_rel(i, 2026 - i, isExplicit=True) for i in range(10)]
PAGE_ALBUMS[4] = {"browseId": "MPREb_4yeo", "title": "4 Your Eyez Only", "year": "2016", "thumbnails": [],
                  "isExplicit": True}
FULL_ALBUMS = [_rel(i, 2026 - i, type="Album") for i in range(10) if i != 4] + [
    _rel(20, 2016, type="Album"),  # a live album, listed after the studio run in YT's default order
    _rel(21, 2024, type="Album"),
    _rel(22, 2022, type="Album"),
    _rel(23, 2021, type="Album"),
    _rel(24, 2015, type="Album"),
    _rel(25, 2007, type="Album"),
    {"browseId": "MPREb_undated", "title": "Undated", "year": None, "thumbnails": [], "type": "Album"},
]


class ArtistYTM:
    def __init__(self, albums_full=FULL_ALBUMS, singles_full=None, fail_albums=False):
        self.albums_full = albums_full
        self.singles_full = singles_full or [_rel(100 + i, 2020) for i in range(120)]
        self.fail_albums = fail_albums
        self.limits = []

    def get_artist(self, browse_id):
        return {
            "name": "Cole",
            "albums": {"browseId": f"MPAD{browse_id}", "params": "albums", "results": PAGE_ALBUMS},
            "singles": {"browseId": f"MPAD{browse_id}", "params": "singles", "results": self.singles_full[:10]},
        }

    def get_artist_albums(self, channel_id, params, limit=100, order=None):
        self.limits.append(limit)
        if params == "albums":
            if self.fail_albums:
                raise RuntimeError("HTTP 429")
            return self.albums_full
        return self.singles_full if limit is None else self.singles_full[:limit]


def _artist_client(monkeypatch, fake):
    monkeypatch.setattr(yt, "_ytmusic", lambda: fake)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda *_a, **_k: [])
    monkeypatch.setattr(yt, "_artist_songs_blocking", lambda _id: [])


def test_artist_lists_every_album_including_page_only_ones(login, client, monkeypatch):
    login()
    fake = ArtistYTM()
    _artist_client(monkeypatch, fake)
    body = client.get("/api/artist/UCfull1").json()
    ids = [a["browseId"] for a in body["albums"]]
    assert "MPREb_4yeo" in ids  # on the page, missing from the full grid
    assert len(ids) == len(set(ids)) == 17  # 16 from the grid + the page-only album
    assert set(ids) >= {a["browseId"] for a in FULL_ALBUMS}
    # Singles beyond the default 100 cap are fetched too.
    assert len(body["singles"]) == 120 and None in fake.limits


def test_artist_albums_newest_first_undated_last(login, client, monkeypatch):
    login()
    _artist_client(monkeypatch, ArtistYTM())
    albums = client.get("/api/artist/UCfull2").json()["albums"]
    years = [a["year"] for a in albums]
    dated = [int(y) for y in years if y]
    assert dated == sorted(dated, reverse=True)
    assert years[-1] is None
    # Within a year, YT's order is kept (grid first, then page-only additions).
    assert [a["browseId"] for a in albums if a["year"] == "2016"] == ["MPREb_20", "MPREb_4yeo"]
    # Explicit flags come from the page items (full-grid items carry none).
    assert next(a for a in albums if a["browseId"] == "MPREb_0")["explicit"] is True


def test_explicit_clean_twin_on_page_is_not_added_twice():
    shown = [{"browseId": "MPREb_clean", "title": "KOD", "year": "2018"}]
    full = [{"browseId": "MPREb_explicit", "title": "KOD", "year": "2018"},
            {"browseId": "MPREb_x", "title": "KOD", "year": "2018"}]  # grid twins are all kept
    merged = yt._merge_releases(shown, full)
    assert [i["browseId"] for i in merged] == ["MPREb_explicit", "MPREb_x"]


def test_failed_full_list_keeps_page_albums_and_caches_briefly(login, client, monkeypatch):
    import time

    from app.routers import catalog
    login()
    _artist_client(monkeypatch, ArtistYTM(fail_albums=True))
    body = client.get("/api/artist/UCfull3").json()
    assert "MPREb_4yeo" in [a["browseId"] for a in body["albums"]]
    assert len(body["albums"]) == 10
    expires, _page = catalog.artist_cache._items["UCfull3"]
    assert expires - time.monotonic() <= catalog.DEGRADED_TTL
