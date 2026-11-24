"""Unofficial shelf speed: fewer MusicBrainz calls with the same shelf, the stored sources row
(stale-while-revalidate, warm-up), user calls before background ones, the early start."""
import asyncio
import json
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sqlmodel import Session, SQLModel

from app import db
from app import external_cache
from app import genius
from app import musicbrainz as mb
from app import schemas as s
from app import unofficial
from app import unofficial_match as um
from app import unofficial_warm
from app import wikipedia as wp
from app import youtube_service as yt
from app.models import ExternalCache, HistoryRow, Like, SavedArtist, TrackRow, User, utcnow
from app.routers import catalog
from app.routers import unofficial as unofficial_router

from test_load_timing import _patch_artist

# Recorded from MusicBrainz on 2026-11-24 (trimmed to the fields read): every request the old code
# made, the old code's results, and the artist lookup the new code makes.
FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "musicbrainz_cole_mac.json").read_text())
COLE_GENIUS = [{"id": i, "title": t, "year": "2011", "artist": "J. Cole", "cover": ""} for i, t in [
    (11659, "Any Given Sunday #1"), (11785, "Any Given Sunday #2"), (89810, "Any Given Sunday #5"),
    (32842, "Truly Yours 2"), (772510, "It’s a Boy")]]
COLE_WIKI = ["Born Sinner", "The Come Up", "The Warm Up", "Friday Night Lights", "Truly Yours", "Truly Yours 2"]
COLE_OFFICIAL = ["Cole World: The Sideline Story", "Born Sinner", "2014 Forest Hills Drive", "The Warm Up",
                 "Friday Night Lights", "The Come Up", "Might Delete Later"]
MAC_WIKI = ["K.I.D.S.", "Best Day Ever", "Macadelic", "Faces", "The High Life", "But My Mackin' Ain't Easy"]
MAC_OFFICIAL = ["Blue Slide Park", "Watching Movies with the Sound Off", "GO:OD AM", "Swimming", "Circles",
                "K.I.D.S.", "Faces"]
CASES = {"J. Cole": (COLE_GENIUS, COLE_WIKI, COLE_OFFICIAL), "Mac Miller": ([], MAC_WIKI, MAC_OFFICIAL)}


@pytest.fixture()
def cache_db(tmp_path, monkeypatch):
    engine = db._make_engine(f"sqlite:///{tmp_path / 'ext.db'}")
    SQLModel.metadata.create_all(engine)
    db.set_engine(engine)
    monkeypatch.setattr(mb, "GATE_SECONDS", 0)
    monkeypatch.setattr(mb, "BACKOFF_SECONDS", 0)
    unofficial._sources_jobs.clear()


def _key(request):
    path = request.url.path.removeprefix("/ws/2/")
    path = "artist/MBID" if path.startswith("artist/") else path
    return path + "?" + "&".join(f"{k}={v}" for k, v in sorted(request.url.params.items()) if k != "fmt")


def _sources(monkeypatch, name, calls):
    projects, wiki, _official = CASES[name]
    responses = FIXTURE[name]["responses"]

    def handler(request):
        calls.append(_key(request))
        return httpx.Response(200, json=responses[_key(request)])

    async def artist_projects(client, artist):
        return projects

    async def mixtape_list(client, qid):
        assert qid == FIXTURE[name]["wikidata"]
        return wiki

    async def no_free(client, qid):
        return []

    async def not_streaming(q):
        return []

    monkeypatch.setattr(genius, "artist_projects", artist_projects)
    monkeypatch.setattr(wp, "enabled", lambda: True)
    monkeypatch.setattr(wp, "mixtape_list", mixtape_list)
    monkeypatch.setattr(wp, "free_list", no_free)
    monkeypatch.setattr(yt, "search_albums", not_streaming)
    return handler


def _old_shelf(name):
    """The shelf the old code built from its recorded MusicBrainz results (same pure steps)."""
    projects, wiki, official = CASES[name]
    old = FIXTURE[name]
    kept = um.filter_release_groups(old["mixtapes"], official, wiki)
    own = [p["title"] for p in projects if um.norm(p["artist"]) == um.norm(name)]
    extras = um.extra_releases(old["extra"], own + wiki, official, [g["title"] for g in kept])
    listed = [g["title"] for g in kept + extras] + [g["title"] for g in old["mixtapes"]]
    gen = um.genius_only(projects, name, [], official, listed)
    out = [(g["id"], g["title"], (g["first-release-date"] or "")[:4] or None) for g in kept + extras]
    out += [(f"genius:{p['id']}", p["title"], p.get("year")) for p in gen]
    return sorted(out)


@pytest.mark.parametrize("name, mb_calls", [("J. Cole", 5), ("Mac Miller", 4)])
def test_recorded_artists_same_shelf_with_fewer_musicbrainz_calls(cache_db, monkeypatch, name, mb_calls):
    calls = []
    handler = _sources(monkeypatch, name, calls)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            return await unofficial.list_releases(c, name, CASES[name][2])

    got = asyncio.run(go())
    assert sorted((r.id, r.title, r.year) for r in got) == _old_shelf(name)
    assert got  # the comparison is not vacuous
    # Old code: 6 calls (search, 2 mixtape browses, url-rels lookup, promo and EP browses). The EP
    # browse now only runs for a corroborated promo part of a series (J. Cole's Any Given Sunday).
    assert len(calls) == mb_calls
    assert all(k in FIXTURE[name]["responses"] for k in calls)
    assert asyncio.run(go()) == got and len(calls) == mb_calls  # the stored sources row: no calls


def test_recorded_lookups_match_the_old_results(cache_db, monkeypatch):
    for name in CASES:
        handler = _sources(monkeypatch, name, [])
        old = FIXTURE[name]

        async def go(n=name, h=handler):
            async with httpx.AsyncClient(transport=httpx.MockTransport(h)) as c:
                mbid = await mb.find_artist(c, n)
                return mbid, await mb.list_mixtapes(c, mbid), await mb.wikidata_id(c, mbid)

        mbid, mixtapes, qid = asyncio.run(go())
        assert (mbid, qid) == (old["mbid"], old["wikidata"])
        # Same groups and statuses; the lookup lists them in another order than the browse did.
        assert sorted(mixtapes, key=lambda g: g["id"]) == sorted(old["mixtapes"], key=lambda g: g["id"])


# ---------------------------------------------------------------- stored sources row

def _fake_mb(monkeypatch, calls, mixtapes):
    async def find_artist(client, name):
        calls.append("find")
        return "m1"

    async def lookup(client, mbid):
        calls.append("lookup")
        return {"wikidata": "", "groups": None}

    async def list_mixtapes(client, mbid):
        calls.append("mixtapes")
        return mixtapes()

    async def nothing(client, name):
        return []

    monkeypatch.setattr(mb, "find_artist", find_artist)
    monkeypatch.setattr(mb, "artist_lookup", lookup)
    monkeypatch.setattr(mb, "list_mixtapes", list_mixtapes)
    monkeypatch.setattr(genius, "artist_projects", nothing)
    monkeypatch.setattr(wp, "enabled", lambda: False)


def _tape(title, date="2010"):
    return {"id": title, "title": title, "primary-type": "Album", "first-release-date": date, "statuses": ["Official"]}


def _age_row(key, days):
    with Session(db.get_engine()) as session:
        row = session.get(ExternalCache, key)
        row.fetched_at = utcnow() - timedelta(days=days)
        session.add(row)
        session.commit()


def test_stale_sources_are_served_at_once_and_refreshed_behind(cache_db, monkeypatch):
    calls = []
    current = [[_tape("Old Tape")]]
    _fake_mb(monkeypatch, calls, lambda: current[0])

    async def go():
        first = await unofficial.list_releases(None, "Artist", [])
        _age_row(unofficial._sources_key("Artist"), 8)
        current[0] = [_tape("New Tape")]
        n = len(calls)
        stale = await unofficial.list_releases(None, "Artist", [])
        assert len(calls) == n  # answered before any MusicBrainz call
        for _ in range(50):
            await asyncio.sleep(0.01)
            if not unofficial._sources_jobs:
                break
        return first, stale, await unofficial.list_releases(None, "Artist", [])

    first, stale, fresh = asyncio.run(go())
    assert [r.title for r in first] == [r.title for r in stale] == ["Old Tape"]
    assert [r.title for r in fresh] == ["New Tape"]
    assert calls.count("find") == 2


def test_partial_sources_are_not_stored(cache_db, monkeypatch):
    calls = []
    _fake_mb(monkeypatch, calls, lambda: [_tape("Tape")])

    async def down(client, name):
        raise genius.GeniusError("answered 403")

    monkeypatch.setattr(genius, "artist_projects", down)
    asyncio.run(unofficial.list_releases(None, "Artist", []))
    asyncio.run(unofficial.list_releases(None, "Artist", []))
    assert calls.count("find") == 2  # a Genius hiccup is retried next visit, not pinned for 7 days


def test_warm_rebuilds_missing_and_expiring_sources_bypassing_component_caches(cache_db, monkeypatch):
    fetched = []

    def handler(request):
        fetched.append(request.url.path)
        if request.url.path == "/ws/2/artist":
            return httpx.Response(200, json={"artists": [{"id": "m1", "name": "Artist", "score": 100}]})
        if request.url.path.startswith("/ws/2/artist/"):
            return httpx.Response(200, json={"relations": [], "release-groups": []})
        return httpx.Response(200, json={"release-count": 0, "releases": []})

    async def nothing(client, name):
        return []

    monkeypatch.setattr(genius, "artist_projects", nothing)
    monkeypatch.setattr(wp, "enabled", lambda: False)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            assert await unofficial.warm(c, "Artist") is True
            n = len(fetched)
            assert await unofficial.warm(c, "Artist") is False  # fresh: nothing to do
            assert len(fetched) == n
            _age_row(unofficial._sources_key("Artist"), 6.5)
            assert await unofficial.warm(c, "Artist") is True
            return n

    n = asyncio.run(go())
    assert n == 3  # search, lookup, release browse
    assert len(fetched) == 2 * n  # the component rows (fresh) were fetched again too

    with Session(db.get_engine()) as session:  # a lost sources row next to fresh component rows
        session.delete(session.get(ExternalCache, unofficial._sources_key("Artist")))
        session.commit()

    async def rebuild():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            return await unofficial.warm(c, "Artist")

    assert asyncio.run(rebuild()) is True
    assert len(fetched) == 2 * n  # built from the component rows: no MusicBrainz call


def test_failed_refresh_is_not_retried_on_every_visit(cache_db, monkeypatch):
    calls = []
    _fake_mb(monkeypatch, calls, lambda: [_tape("Tape")])

    async def go():
        await unofficial.list_releases(None, "Artist", [])
        _age_row(unofficial._sources_key("Artist"), 8)

        async def down(client, name):
            raise genius.GeniusError("answered 403")

        monkeypatch.setattr(genius, "artist_projects", down)
        for _ in range(3):
            assert [r.title for r in await unofficial.list_releases(None, "Artist", [])] == ["Tape"]
            await asyncio.sleep(0.02)  # the refresh runs (partial: not stored)

    asyncio.run(go())
    assert calls.count("find") == 2  # the first build and one refresh


def test_warm_up_run_survives_failures(monkeypatch):
    monkeypatch.setattr(unofficial_warm, "PAUSE", 0)
    monkeypatch.setattr(unofficial_warm, "ERROR_PAUSE", 0)
    monkeypatch.setattr(unofficial_warm, "_top_artists", lambda: ["A", "B", "C", "D", "E", "F"])
    tried = []

    async def warm(client, name):
        tried.append(name)
        if name == "B":
            raise ValueError("odd row")
        if name in "DEF":
            raise mb.MusicBrainzError("MusicBrainz is unavailable")
        return name != "C"

    monkeypatch.setattr(unofficial, "warm", warm)
    assert asyncio.run(unofficial_warm.run_once(None)) == 1
    assert tried == ["A", "B", "C", "D", "E", "F"]
    monkeypatch.setattr(unofficial_warm, "MAX_FAILURES", 2)
    tried.clear()
    asyncio.run(unofficial_warm.run_once(None))
    assert tried == ["A", "B", "C", "D", "E"]  # two MusicBrainz failures in a row end the run


def test_warm_up_picks_saved_then_most_played_and_liked(cache_db):
    def track_row(tid, artist):
        return TrackRow(id=tid, data=json.dumps({"id": tid, "title": "x", "artist": artist}))

    with Session(db.get_engine()) as session:
        session.add(User(id=1, username="u", password_hash="x"))
        session.commit()
        session.add_all([track_row("t1", "Played A, Guest"), track_row("t2", "Played B"), track_row("t3", "Liked C"),
                         TrackRow(id="t4", data=json.dumps({"artist": "Tyler, The Creator", "artistId": "UCt"})),
                         TrackRow(id="t5", data=json.dumps({"artist": "Tyler, The Creator, Kali", "artistId": "UCt"}))])
        session.commit()
        session.add(SavedArtist(user_id=1, browse_id="UCs", data=json.dumps({"browse_id": "UCs", "name": "Saved S"})))
        session.add_all([HistoryRow(user_id=1, track_id="t1") for _ in range(4)])
        session.add_all([HistoryRow(user_id=1, track_id="t2") for _ in range(7)])
        session.add_all([HistoryRow(user_id=1, track_id="t4") for _ in range(4)])
        session.add_all([HistoryRow(user_id=1, track_id="t5") for _ in range(2)])
        session.add(Like(user_id=1, track_id="t3"))
        session.commit()
        # Tyler's id: 4 + 2 plays under its most played text; one like counts LIKE_WEIGHT (5).
        assert unofficial_warm.top_artists(session) == ["Saved S", "Played B", "Tyler, The Creator", "Liked C",
                                                        "Played A"]
        assert unofficial_warm.top_artists(session, limit=2) == ["Saved S", "Played B"]


# ---------------------------------------------------------------- priority and early start

def test_user_calls_go_before_background_calls(monkeypatch):
    monkeypatch.setattr(mb, "GATE_SECONDS", 0.05)
    monkeypatch.setattr(mb, "FOREGROUND_QUIET", 0.1)
    monkeypatch.setattr(mb, "BACKGROUND_POLL", 0.01)
    order = []

    def handler(request):
        order.append(request.url.params["who"])
        return httpx.Response(200, json={})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            async def bg():
                with mb.background():
                    await mb._fetch(c, "x", {"who": "bg"})

            async def user(i):
                await mb._fetch(c, "x", {"who": f"user{i}"})

            await asyncio.gather(user(0), bg(), user(1), user(2))

    asyncio.run(go())
    assert order == ["user0", "user1", "user2", "bg"]


def test_shelf_lookups_start_before_the_artist_page_is_built(monkeypatch):
    _patch_artist(monkeypatch, [], delay=0.0)
    events = []

    async def slow_page(browse_id):
        events.append("page:start")
        await asyncio.sleep(0.2)
        events.append("page:end")
        return s.ArtistPage(browse_id=browse_id, name="Cole")

    async def list_releases(client, name, official):
        events.append(f"sources:{name}")
        assert await official == []
        return []

    monkeypatch.setattr(unofficial_router, "artist_page", slow_page)
    monkeypatch.setattr(unofficial, "list_releases", list_releases)
    asyncio.run(unofficial_router.shelf(None, "UCearly"))
    assert events.index("sources:Cole") < events.index("page:end")


def test_artist_page_prewarms_the_unofficial_shelf(monkeypatch):
    _patch_artist(monkeypatch, [])
    monkeypatch.setattr(catalog, "PREWARM_UNOFFICIAL", True)
    runs = []

    async def list_releases(client, name, official):
        runs.append(name)
        await official
        await asyncio.sleep(0.1)  # MusicBrainz still answering when the shelf asks
        return []

    class _Req:
        class app:  # noqa: N801 - stands in for request.app.state.http
            class state:  # noqa: N801
                http = None

    monkeypatch.setattr(unofficial, "list_releases", list_releases)

    async def run():
        await catalog.artist("UCmix", _Req(), prefetch=True)
        assert runs == []  # a prefetch builds the page only
        await catalog.artist("UCmix", _Req())
        assert await unofficial_router.artist_unofficial("UCmix", _Req()) == s.UnofficialShelf()

    asyncio.run(run())
    assert runs == ["Cole"]  # the shelf's request joined the prewarmed build
