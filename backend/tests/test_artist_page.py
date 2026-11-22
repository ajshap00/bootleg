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
