"""The artist page's "Similar artists" shelf, parsed from get_artist's `related` block."""
from app import schemas as s
from app import youtube_service as yt

RAW = {
    "name": "Drake",
    "channelId": "UCself",
    "related": {
        "results": [
            {
                "browseId": "UCa",
                "title": "Future",
                "subscribers": "10M",
                "thumbnails": [
                    {"url": "https://lh3.googleusercontent.com/a=w60-h60-l90-rj", "width": 60, "height": 60},
                    {"url": "https://lh3.googleusercontent.com/a=w226-h226-l90-rj", "width": 226, "height": 226},
                ],
            },
            {"browseId": "UCa", "title": "Future again"},  # duplicate id: dropped
            {"title": "No id"},  # unusable: dropped
            {"browseId": "UCself", "title": "Drake"},  # the artist itself: dropped
            {"browseId": "UCb", "title": "21 Savage", "thumbnails": []},
        ]
    },
}


def test_related_artists_parse():
    out = yt.related_artists(RAW)
    assert [(a.browse_id, a.name) for a in out] == [("UCa", "Future"), ("UCb", "21 Savage")]
    assert out[0].artwork_url and "w544-h544" in out[0].artwork_url
    assert out[0].subscribers == "10M"
    assert out[1].artwork_url is None


def test_related_artists_missing_block():
    assert yt.related_artists({"name": "X"}) == []
    assert yt.related_artists({"related": None}) == []


def test_old_stored_page_loads_without_related():
    page = s.ArtistPage.model_validate({"browseId": "UCx", "name": "X"})
    assert page.related == []
    assert "related" in page.model_dump(by_alias=True)
