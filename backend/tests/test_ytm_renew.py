"""A long-lived YT Music client that YT Music stops answering is rebuilt (`_renew_ytmusic`), and a
rate-limited Spotify leaves search on YT Music's full answer."""
import asyncio
import time

import pytest

from app import spotify_catalog as spc
from app import youtube_service as yt
from app.routers import catalog

MAC = {"resultType": "artist", "artist": "Mac Miller", "browseId": "UCmac", "thumbnails": []}
SWIMMING = {"resultType": "album", "browseId": "MPREswim", "title": "Swimming", "type": "Album",
            "artists": [{"name": "Mac Miller", "id": "UCmac"}]}
TOP = {"category": "Top result", "resultType": "artist", "artists": [{"name": "Mac Miller", "id": "UCmac"}],
       "thumbnails": []}


def _no_results(query):
    # What ytmusicapi raises when YT Music answers a search with its "No results" message.
    return KeyError(f"Unable to find 'sectionListRenderer' on {{'messageRenderer': {{'text': "
                    f"{{'runs': [{{'text': 'No results for '}}, {{'text': '{query}'}}]}}}}}}")


@pytest.fixture()
def stale_client(monkeypatch):
    """A built client older than the renewal threshold; `fresh()` says whether it was dropped."""
    monkeypatch.setattr(yt, "_ytm", object())
    monkeypatch.setattr(yt, "_ytm_built", time.monotonic() - yt.CLIENT_RENEW_SECONDS - 1)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    return lambda: yt._ytm is None


def test_search_cut_off_client_is_renewed_and_retried(monkeypatch, stale_client):
    calls = []

    def ytm(query, filt):
        calls.append(filt)
        if not stale_client():
            raise _no_results(query)
        return {None: [TOP, MAC], "songs": [], "albums": [SWIMMING], "artists": [MAC], "videos": []}[filt]

    monkeypatch.setattr(yt, "_ytm_search_blocking", ytm)
    results, degraded = asyncio.run(yt.search_with_status("mac miller"))
    assert len(calls) == 10  # one round on the old client, one on the fresh one
    assert not degraded
    assert results.top and results.top.type == "artist" and results.top.artist.name == "Mac Miller"
    assert [a.browse_id for a in results.artists] == ["UCmac"]
    assert [a.title for a in results.albums] == ["Swimming"]


def test_young_client_is_not_renewed_for_a_query_with_no_results(monkeypatch, stale_client):
    monkeypatch.setattr(yt, "_ytm_built", time.monotonic())  # just built: a real "no results"
    calls = []

    def ytm(query, filt):
        calls.append(filt)
        return []

    monkeypatch.setattr(yt, "_ytm_search_blocking", ytm)
    results, _ = asyncio.run(yt.search_with_status("qzxvjwkq"))
    assert len(calls) == 5 and not stale_client()
    assert results.artists == [] and results.songs == []


def test_timeouts_never_renew_the_client(monkeypatch, stale_client):
    def ytm(query, filt):
        if filt in (None, "artists", "albums"):
            raise RuntimeError("read timed out")
        return []

    monkeypatch.setattr(yt, "_ytm_search_blocking", ytm)
    _, degraded = asyncio.run(yt.search_with_status("mac miller"))
    assert degraded and not stale_client()


class _BadThenGood:
    """A client whose artist pages stopped parsing (and whose `get_user` fails, as on any real artist)."""

    def get_artist(self, browse_id):
        raise KeyError("musicImmersiveHeaderRenderer")

    def get_user(self, browse_id):
        raise KeyError("musicVisualHeaderRenderer")


class _Good:
    def get_artist(self, browse_id):
        return {"name": "Mac Miller", "channelId": browse_id}


def test_unparseable_artist_page_retries_on_a_fresh_client(monkeypatch, stale_client):
    monkeypatch.setattr(yt, "_ytm", _BadThenGood())
    real_build = yt._ytmusic

    def build():
        if yt._ytm is None:  # renewed: the next session answers properly
            yt._ytm = _Good()
        return real_build()

    monkeypatch.setattr(yt, "_ytmusic", build)
    raw, is_channel = yt._artist_or_channel_blocking("UCmac")
    assert raw["name"] == "Mac Miller" and not is_channel


def test_paused_spotify_search_is_yt_music_not_degraded(login, client, monkeypatch):
    async def no_call(path, params=None):
        raise AssertionError("Spotify must not be called while paused")

    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "_get", no_call)
    monkeypatch.setattr(spc, "_pause_loaded", True)
    monkeypatch.setattr(spc, "_paused_until", time.monotonic() + 3600)
    calls = []

    def ytm(query, filt):
        calls.append(filt)
        return {None: [TOP, MAC], "songs": [], "albums": [SWIMMING], "artists": [MAC], "videos": []}[filt]

    monkeypatch.setattr(yt, "_ytm_search_blocking", ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])
    catalog.search_cache.clear()
    login()
    body = client.get("/api/search", params={"q": "Mac Miller"}).json()
    assert body["spotify"] is False and body["top"]["artist"]["name"] == "Mac Miller"
    assert [a["title"] for a in body["albums"]] == ["Swimming"]
    # Cached for the normal lifetime, not the 30 s a degraded answer gets.
    expires = catalog.search_cache._items["mac miller"][0]
    assert expires - time.monotonic() > catalog.DEGRADED_TTL
