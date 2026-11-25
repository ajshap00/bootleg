"""Channels YT Music search lists as artists whose page is an empty shell: hidden from search once seen."""
import asyncio

import pytest

from app import schemas as s
from app import unreleased
from app import youtube_service as yt
from app.routers import catalog
from app.routers.catalog import _check_artists as real_check_artists

# What YT Music answers for such a channel: an artist header, one "Music" tab with no content.
SHELL = {
    "header": {"musicImmersiveHeaderRenderer": {"title": {"runs": [{"text": "Drake"}]}}},
    "contents": {"singleColumnBrowseResultsRenderer": {"tabs": [{"tabRenderer": {"title": "Music", "selected": True}}]}},
}


class ShellYTM:
    """ytmusicapi on an empty page: one browse, then a KeyError (and `get_user` fails on its header)."""

    def __init__(self, response):
        self.response = response

    def _send_request(self, endpoint, body):
        return self.response

    def get_artist(self, browse_id):
        self._send_request("browse", {"browseId": browse_id})
        raise KeyError("Unable to find 'twoColumnBrowseResultsRenderer'")

    def get_user(self, browse_id):
        raise KeyError("Unable to find 'musicVisualHeaderRenderer'")


class GoodYTM:
    def get_artist(self, browse_id):
        return {"name": "Drake", "channelId": browse_id}


@pytest.fixture(autouse=True)
def _fresh():
    for cache in (yt._empty_artists, unreleased._raw_cache):
        cache.clear()
    for cache in (catalog._artists_checked, catalog.artist_cache, catalog.search_cache):
        cache.clear()
    yield
    yt._empty_artists.clear()


def _summary(bid, name="Drake"):
    return s.ArtistSummary(browse_id=bid, name=name)


def test_empty_artist_page_is_404_and_hidden_from_search(login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: ShellYTM(SHELL))
    r = client.get("/api/artist/UCshell00000000000000000")
    assert r.status_code == 404 and r.json()["error"] == "not_an_artist"
    assert yt.is_empty_artist("UCshell00000000000000000")

    catalog.search_cache.set("drake", s.SearchResults(
        query="drake",
        top=s.TopResult(type="artist", artist=_summary("UCshell00000000000000000")),
        artists=[_summary("UCreal000000000000000000"), _summary("UCshell00000000000000000")],
    ))
    body = client.get("/api/search", params={"q": "drake"}).json()
    assert [a["browseId"] for a in body["artists"]] == ["UCreal000000000000000000"]
    assert body.get("top") is None


def test_unparsed_page_is_404_but_stays_listed(login, client, monkeypatch):
    """A page that did not parse for another reason (a client gone bad) is never hidden."""
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: ShellYTM({"contents": {}}))
    assert client.get("/api/artist/UCbroken0000000000000000").status_code == 404
    assert not yt.is_empty_artist("UCbroken0000000000000000")


def test_artist_that_now_has_a_page_is_listed_again(monkeypatch):
    monkeypatch.setattr(yt, "_ytmusic", lambda: ShellYTM(SHELL))
    with pytest.raises(yt.ApiError):
        yt._artist_or_channel_blocking("UCsoon")
    assert yt.is_empty_artist("UCsoon")
    monkeypatch.setattr(yt, "_ytmusic", lambda: GoodYTM())
    raw, is_channel = yt._artist_or_channel_blocking("UCsoon")
    assert raw["name"] == "Drake" and not is_channel
    assert not yt.is_empty_artist("UCsoon")


def test_search_checks_each_youtube_artist_once(monkeypatch):
    monkeypatch.setattr(catalog, "_check_artists", real_check_artists)
    calls = []

    async def fetch(browse_id):
        calls.append(browse_id)
        if browse_id == "UCshell":
            yt._empty_artists[browse_id] = float("inf")
            raise yt.ApiError(404, "not an artist page", "not_an_artist")
        if browse_id == "UCflaky":
            raise yt.ExtractionError("Artist lookup failed", "timed out")
        return {"name": "x"}, False

    monkeypatch.setattr(unreleased, "fetch_artist_raw", fetch)
    artists = [_summary(b) for b in ("UCgood", "UCshell", "UCflaky", "sp:artist:1")]

    async def run():
        catalog._check_artists(artists)
        await asyncio.gather(*list(catalog._background))
        catalog._check_artists(artists)
        await asyncio.gather(*list(catalog._background))

    asyncio.run(run())
    # Spotify ids are not YT pages; a failed check runs again, a finished one does not.
    assert sorted(calls) == ["UCflaky", "UCflaky", "UCgood", "UCshell"]
    assert yt.is_empty_artist("UCshell") and not yt.is_empty_artist("UCgood")


def test_shell_on_a_stale_client_is_retried_not_hidden(monkeypatch):
    """A real artist answered as a shell by a client gone bad: the fresh client's page wins, no mark."""
    import time

    monkeypatch.setattr(yt, "_ytm", ShellYTM(SHELL))
    monkeypatch.setattr(yt, "_ytm_built", time.monotonic() - yt.CLIENT_RENEW_SECONDS - 1)
    real_build = yt._ytmusic

    def build():
        if yt._ytm is None:  # renewed: the next session answers properly
            yt._ytm = GoodYTM()
        return real_build()

    monkeypatch.setattr(yt, "_ytmusic", build)
    raw, is_channel = yt._artist_or_channel_blocking("UCreal")
    assert raw["name"] == "Drake" and not is_channel
    assert not yt.is_empty_artist("UCreal")
