"""Artist page speed: stored pages (stale-while-revalidate), the From YouTube shelf kept out of the
page, play counts, the background warm-up, and shelves that keep loading instead of giving up."""
import asyncio
import time
from datetime import timedelta

import pytest

from app import artist_warm, external_cache, unofficial, unreleased
from app import schemas as s
from app import youtube_service as yt
from app.routers import catalog
from app.routers import unofficial as unofficial_router

PLAYS_ROW = {
    "musicResponsiveListItemRenderer": {
        "playlistItemData": {"videoId": "vid00000001"},
        "flexColumns": [
            {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Nights"}]}}},
            {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "345M plays"}]}}},
        ],
    }
}


class PageYTM:
    """An artist page whose songs shelf carries a play count only in the raw response."""

    def __init__(self):
        self.lookups = []  # a list: get_artist runs with a recording proxy as `self`

    @property
    def calls(self):
        return len(self.lookups)

    def _send_request(self, endpoint, body):
        return {"contents": [PLAYS_ROW]}

    def get_artist(self, browse_id):
        self.lookups.append(browse_id)
        self._send_request("browse", {"browseId": browse_id})
        return {
            "name": "Frank",
            "songs": {"browseId": None, "results": [
                {"videoId": "vid00000001", "title": "Nights", "artists": [{"name": "Frank", "id": browse_id}],
                 "views": None, "thumbnails": []},
            ]},
            "albums": {"results": [{"browseId": "MPREb_blond", "title": "Blond", "year": "2016", "thumbnails": []}]},
        }


@pytest.fixture()
def fake(monkeypatch, client):
    ytm = PageYTM()
    searches = []
    monkeypatch.setattr(yt, "_ytmusic", lambda: ytm)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=15: searches.append(q) or [])
    monkeypatch.setattr(catalog, "PERSIST_ARTIST_PAGES", True)
    catalog.artist_cache.clear()
    catalog.last_artist_pages.clear()
    unreleased._raw_cache.clear()
    ytm.searches = searches
    return ytm


def _forget_memory():
    """What a restart forgets."""
    catalog.artist_cache.clear()
    unreleased._raw_cache.clear()


def _age_store(browse_id, seconds):
    key = catalog.store_key(browse_id)
    value, _ = external_cache.read_with_age(key)
    from sqlmodel import Session

    from app.db import get_engine
    from app.models import ExternalCache, utcnow

    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        row.fetched_at = utcnow() - timedelta(seconds=seconds)
        session.add(row)
        session.commit()
    return value


def test_play_counts_come_from_the_raw_songs_shelf(fake, login, client):
    login()
    body = client.get("/api/artist/UCfrank").json()
    assert body["topSongs"][0]["views"] == 345_000_000


def test_page_does_not_wait_for_the_mixtape_search(fake, login, client):
    login()
    body = client.get("/api/artist/UCfrank?prefetch=true").json()
    assert body["fromYoutube"] == [] and fake.searches == []
    assert client.get("/api/artist/UCfrank/youtube").json() == []
    assert fake.searches == ["Frank mixtape"]


def test_stored_page_serves_after_restart_without_youtube(fake, login, client):
    login()
    assert client.get("/api/artist/UCfrank").status_code == 200
    _forget_memory()
    body = client.get("/api/artist/UCfrank").json()
    assert body["name"] == "Frank" and body["stale"] is False
    assert fake.calls == 1  # served from the store


def test_stale_page_serves_at_once_and_an_open_rebuilds_it(fake, login, client):
    login()
    client.get("/api/artist/UCfrank")
    _forget_memory()
    _age_store("UCfrank", 3600)
    # A prefetch gets the stored page, marked stale, and starts nothing.
    assert client.get("/api/artist/UCfrank?prefetch=true").json()["stale"] is True
    assert fake.calls == 1
    # An open gets it too, and rebuilds in the background; the next request has the fresh page.
    assert client.get("/api/artist/UCfrank").json()["stale"] is True
    deadline = time.monotonic() + 3
    while fake.calls < 2 or "UCfrank" in catalog._artist_builds:
        assert time.monotonic() < deadline
        time.sleep(0.02)
    body = client.get("/api/artist/UCfrank").json()
    assert body["stale"] is False and fake.calls == 2
    assert external_cache.read_with_age(catalog.store_key("UCfrank"))[1] < timedelta(minutes=1)


def test_page_older_than_a_week_is_rebuilt(fake, login, client):
    login()
    client.get("/api/artist/UCfrank")
    _forget_memory()
    _age_store("UCfrank", 8 * 24 * 3600)
    assert client.get("/api/artist/UCfrank").json()["stale"] is False
    assert fake.calls == 2


def test_degraded_page_is_not_stored(fake, login, client, monkeypatch):
    login()

    async def degraded(browse_id, raw_page=None):
        return s.ArtistPage(browse_id=browse_id, name="Frank"), True, False

    monkeypatch.setattr(yt, "artist_with_status", degraded)
    client.get("/api/artist/UCfrank")
    assert external_cache.read_with_age(catalog.store_key("UCfrank")) is None


def test_warm_up_rebuilds_missing_pages_and_stops_on_youtube_failure(fake, monkeypatch):
    monkeypatch.setattr(artist_warm, "PAUSE", 0)
    monkeypatch.setattr(artist_warm, "_top_ids", lambda: ["UCa", "UCb", "UCc"])
    external_cache.write_cache(catalog.store_key("UCb"), {"browseId": "UCb", "name": "B"})  # fresh: skipped
    built = []

    async def rebuild(browse_id):
        built.append(browse_id)
        if browse_id == "UCc":
            raise yt.ExtractionError("Artist lookup failed", "429")
        return s.ArtistPage(browse_id=browse_id, name="x")

    monkeypatch.setattr(catalog, "rebuild_artist_page", rebuild)
    assert asyncio.run(artist_warm.run_once()) == 1
    assert built == ["UCa", "UCc"]


def test_warm_up_picks_saved_then_played_artist_ids(client):
    import json

    from sqlmodel import Session

    from app.db import get_engine
    from app.models import SavedArtist, User

    with Session(get_engine()) as session:
        session.add(User(id=1, username="u", password_hash="x"))
        session.commit()
        session.add(SavedArtist(user_id=1, browse_id="UCsaved", data=json.dumps({"name": "Saved One"})))
        session.commit()
    assert artist_warm._top_ids() == ["UCsaved"]


# ---------------------------------------------------------------- shelves keep loading


@pytest.fixture(autouse=True)
def _no_raw_lookup(monkeypatch):
    async def fail(browse_id, seconds):
        raise yt.ExtractionError("Artist lookup failed", "offline")

    monkeypatch.setattr(unreleased, "artist_raw", fail)


def _req():
    class _Req:
        class app:  # noqa: N801 - stands in for request.app.state.http
            class state:  # noqa: N801
                http = None

    return _Req()


def test_unofficial_shelf_answers_pending_then_complete(monkeypatch):
    monkeypatch.setattr(unofficial_router, "SHELF_WAIT", 0.05)
    gate = asyncio.Event()

    async def page(browse_id, **_kw):
        return s.ArtistPage(browse_id=browse_id, name="Cole")

    async def list_releases(client, name, official):
        await official
        await gate.wait()
        return [s.UnofficialRelease(id="g1", title="Tape")]

    monkeypatch.setattr(unofficial_router, "artist_page", page)
    monkeypatch.setattr(unofficial, "list_releases", list_releases)

    async def run():
        first = await unofficial_router.artist_unofficial("UCcole", _req())
        assert first == s.UnofficialShelf(releases=[], degraded=True)  # still building: not "nothing found"
        gate.set()
        await asyncio.sleep(0.05)
        return await unofficial_router.artist_unofficial("UCcole", _req())

    assert asyncio.run(run()) == s.UnofficialShelf(releases=[s.UnofficialRelease(id="g1", title="Tape")])


def test_unofficial_shelf_retries_a_musicbrainz_failure_then_settles(monkeypatch):
    from app import musicbrainz as mb

    tries = []

    async def page(browse_id, **_kw):
        return s.ArtistPage(browse_id=browse_id, name="Cole")

    async def sources(client, name):
        tries.append(name)
        raise mb.MusicBrainzError("503")

    monkeypatch.setattr(unofficial_router, "artist_page", page)
    monkeypatch.setattr(unofficial, "sources", sources)  # the real list_releases records the failure

    async def poll():
        return (await unofficial_router.artist_unofficial("UCcole", _req())).degraded

    async def run():
        answers = []
        for attempt in range(unofficial_router.MAX_SHELF_FAILURES - 1):
            # Polls inside MB_FAILURE_TTL stay pending and try nothing.
            answers.append([await poll() for _ in range(3)])
            assert len(tries) == attempt + 1
            unofficial._mb_failed.clear()  # MB_FAILURE_TTL over: the next poll really retries
        answers.append([await poll()])  # the last allowed try fails too
        return answers

    answers = asyncio.run(run())
    assert all(all(a) for a in answers[:-1])
    assert answers[-1] == [False]  # out of retries: complete (and empty)
    assert len(tries) == unofficial_router.MAX_SHELF_FAILURES


def test_failed_unreleased_search_stays_pending_until_its_retries_run_out(monkeypatch):
    async def boom():
        raise yt.ExtractionError("YouTube search failed", "429")

    async def run():
        key = "ytdlp|x leak"
        unreleased._results.pop(key, None)
        pending = []
        for _ in range(unreleased.MAX_SEARCH_FAILURES):
            found = unreleased._search(key, boom)
            if isinstance(found, asyncio.Task):
                await asyncio.wait([found])
            pending.append(unreleased._failures.get(key, 0) < unreleased.MAX_SEARCH_FAILURES)
            unreleased._results[key] = (0.0, unreleased._results[key][1])  # FAILURE_TTL over: retry
        return pending

    assert asyncio.run(run()) == [True] * (unreleased.MAX_SEARCH_FAILURES - 1) + [False]


def test_slow_songs_call_serves_the_shelf_marked_stale_and_unstored(fake, login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "ARTIST_PART_SECONDS", 0.05)

    def slow_songs(browse_id):
        time.sleep(0.5)
        return []

    monkeypatch.setattr(yt, "_artist_songs_blocking", slow_songs)
    fake_songs = {"browseId": "VLsongs"}
    real_get = PageYTM.get_artist

    def with_playlist(self, browse_id):
        raw = real_get(self, browse_id)
        raw["songs"].update(fake_songs)
        return raw

    monkeypatch.setattr(PageYTM, "get_artist", with_playlist)
    started = time.monotonic()
    body = client.get("/api/artist/UCfrank").json()
    assert time.monotonic() - started < 0.4
    assert body["stale"] is True and [t["title"] for t in body["topSongs"]] == ["Nights"]  # the page's own shelf
    assert external_cache.read_with_age(catalog.store_key("UCfrank")) is None


def test_partial_rebuild_keeps_serving_the_stored_page_and_backs_off(fake, login, client, monkeypatch):
    login()
    client.get("/api/artist/UCfrank")
    _forget_memory()
    _age_store("UCfrank", 3600)

    async def partial(browse_id, raw_page=None):
        return s.ArtistPage(browse_id=browse_id, name="Frank"), True, False  # throttled: albums missing

    monkeypatch.setattr(yt, "artist_with_status", partial)
    assert client.get("/api/artist/UCfrank").json()["stale"] is True
    deadline = time.monotonic() + 3
    while "UCfrank" in catalog._artist_builds or "UCfrank" not in catalog._refresh_failed:
        assert time.monotonic() < deadline
        time.sleep(0.02)
    body = client.get("/api/artist/UCfrank").json()
    assert body["stale"] is True and [a["title"] for a in body["albums"]] == ["Blond"]  # the stored page


def test_released_songs_build_waits_for_the_whole_release_list(monkeypatch):
    monkeypatch.setattr(yt, "ARTIST_PART_SECONDS", 0.01)

    class SlowGrid:
        def get_artist_albums(self, channel_id, params, limit=None):
            time.sleep(0.1)
            return [{"browseId": "MPREb_full", "title": "Full", "year": "2020"}]

    monkeypatch.setattr(yt, "_ytmusic", lambda: SlowGrid())
    block = {"browseId": "UCx", "params": "p", "results": [{"browseId": "MPREb_shown", "title": "Shown", "year": "2021"}]}
    items, failed = asyncio.run(yt._artist_releases(block))  # no time box: the released-songs build
    assert not failed and {i["browseId"] for i in items} >= {"MPREb_full"}
    items, failed = asyncio.run(yt._artist_releases(block, yt.ARTIST_PART_SECONDS))  # the artist page
    assert failed and [i["browseId"] for i in items] == ["MPREb_shown"]
