"""Unofficial projects outside MusicBrainz Mixtape/Street (J. Cole "Any Given Sunday") and Genius-only
projects: corroboration, series siblings, fakes staying out, genius:<id> resolution."""
import asyncio

import httpx
import pytest
from sqlmodel import SQLModel

from app import db
from app import genius
from app import musicbrainz as mb
from app import schemas as s
from app import soundcloud_service as sc
from app import unofficial
from app import unofficial_match as um
from app import wikipedia as wp
from app import youtube_service as yt

from conftest import track


def grp(title, statuses=(), ptype="EP", secondary=(), promo=False, date="2011-07-01", id_=None):
    return {"id": id_ or title, "title": title, "primary-type": ptype, "secondary-types": list(secondary),
            "first-release-date": date, "statuses": list(statuses), "promo": promo}


def mix(title, statuses, date="2010-01-01"):
    return {"id": title, "title": title, "primary-type": "Album", "first-release-date": date, "statuses": list(statuses)}


# Shapes from MusicBrainz / Genius / Wikipedia for J. Cole (2026-11-23).
COLE_EXTRA = [
    grp("Any Given Sunday #1", ["Promotion"], promo=True),
    grp("Any Given Sunday #2", ["Promotion"], promo=True),
    grp("Any Given Sunday #5", ["Promotion"], promo=True),
    grp("Born Sinner", ["Withdrawn"], ptype="Album", promo=True),
    grp("Birthday Blizzard ’26", ["Withdrawn"], promo=True),
    grp("Any Given Sunday #3"),
    grp("Any Given Sunday #4"),
    grp("Yours Truly"),
    grp("Jodeci 2 (remix)", secondary=["Remix"]),
]
COLE_GENIUS = [{"id": i, "title": t, "year": "2011", "artist": "J. Cole", "cover": ""} for i, t in [
    (11659, "Any Given Sunday #1"), (11785, "Any Given Sunday #2"), (89810, "Any Given Sunday #5"),
    (11280, "Cole World: The Sideline Story"), (32842, "Truly Yours 2"), (1310462, "The Warm Up to The Warm Up (Sampler)"),
    (772510, "It’s a Boy"),
]] + [{"id": 889380, "title": "D-Day: A Gangsta Grillz Mixtape", "year": "2022", "artist": "Dreamville", "cover": ""}]
COLE_WIKI = ["Cole World: The Sideline Story", "Born Sinner", "Revenge of the Dreamers", "D-Day: A Gangsta Grillz Mixtape",
             "The Come Up", "The Warm Up", "Friday Night Lights", "Might Delete Later", "Truly Yours", "Truly Yours 2",
             "Lewis Street", "Birthday Blizzard '26"]
COLE_OFFICIAL = ["Cole World: The Sideline Story", "Born Sinner", "2014 Forest Hills Drive", "Birthday Blizzard ’26",
                 "The Warm Up", "Friday Night Lights", "The Come Up", "Might Delete Later", "Lewis Street"]
# The nine fan-made tapes an earlier fix removed (Mixtape/Street, Bootleg or no status, not on Wikipedia).
COLE_FAKES = [mix(t, st) for t, st in [
    ("The Genesis Of Cole", ["Bootleg"]), ("Better Than Your Average", ["Bootleg"]),
    ("Wonders of a Cole World", ["Bootleg"]), ("The Blow Up", ["Bootleg"]), ("Roc Nation 2011", ["Bootleg"]),
    ("Me Myself and the World", [""]), ("Return of Simba", [""]), ("Mixtape for the Ville Pt 2", [""]),
    ("Villematic - EP", ["Bootleg"]),
]]
COLE_MIXTAPES = COLE_FAKES + [mix("Truly Yours", ["Official"], "2013"), mix("Truly Yours 2", ["Official"], "2013")]


def titles(rows):
    return [r["title"] for r in rows]


# ---------------------------------------------------------------- pure rules

def test_promo_ep_needs_a_second_source_and_brings_its_series():
    own = [p["title"] for p in COLE_GENIUS if p["artist"] == "J. Cole"]
    kept = um.extra_releases(COLE_EXTRA, own + COLE_WIKI, COLE_OFFICIAL, ["Truly Yours", "Truly Yours 2"])
    assert sorted(titles(kept)) == [f"Any Given Sunday #{i}" for i in range(1, 6)]


def test_promotion_alone_is_not_enough():
    drizzy = grp('Drake "Drizzy" Rogers.', ["Promotion"], ptype="Album", promo=True)
    assert um.extra_releases([drizzy], ["Room for Improvement"], [], []) == []


@pytest.mark.parametrize("g", [
    grp("Any Given Sunday", ["Bootleg"], ptype="Album", secondary=["Compilation"], promo=True),  # fan comp
    grp("Any Given Sunday #1", ["Promotion"], ptype="Single", promo=True),
    grp("Any Given Sunday #1", ["Promotion"], secondary=["Live"], promo=True),
    grp("Born Sinner", ["Withdrawn"], ptype="Album", promo=True),  # official
])
def test_extra_group_exclusions(g):
    assert um.extra_releases([g], ["Any Given Sunday #1", "Any Given Sunday", "Born Sinner"], ["Born Sinner"], []) == []


def test_corroboration_is_strict_about_subtitles():
    inst = grp("Tha Carter III (Instrumentals)", ["Promotion"], ptype="Album", promo=True)
    assert um.extra_releases([inst], ["Tha Carter III"], [], []) == []
    projects = [{"id": 1, "title": "No Ceilings 3 [A-Side]", "artist": "Lil Wayne"},
                {"id": 2, "title": "Watching Movies with the Sound Off (10th Anniversary)", "artist": "Lil Wayne"}]
    assert um.genius_only(projects, "Lil Wayne", ["No Ceilings 3", "Watching Movies with the Sound Off"], [], []) == []


FREE_PAGE = """==Albums==
===Studio albums===
{| class="wikitable"
! scope="row"| ''[[Bang 3]]''
|}
===Mixtapes===
{| class="wikitable"
! scope="row"| ''[[Bang (mixtape)|Bang]]''
|}
==Free releases==
* ''Mulah Express'' (2010)
==EPs==
* ''Ottopsy'' (2018)
"""


def test_wikipedia_free_release_sections_only():
    assert wp.free_release_titles(FREE_PAGE) == ["Bang", "Mulah Express"]
    assert wp.mixtape_titles(FREE_PAGE) == ["Bang 3", "Bang", "Ottopsy"]


def test_series_sibling_needs_a_kept_part():
    assert um.extra_releases([grp("Any Given Sunday #3")], ["Any Given Sunday #3"], [], []) == []


def test_genius_only_needs_wikipedia_and_skips_editions_and_other_artists():
    projects = [
        {"id": 1, "title": "The Leak", "artist": "Lil Wayne"},
        {"id": 2, "title": "My Face Can’t Be Felt (Unofficial)", "artist": "Lil Wayne"},
        {"id": 3, "title": "Sorry 4 the Wait (Re-Release)", "artist": "Lil Wayne"},
        {"id": 4, "title": "Like Father, Like Son", "artist": "Birdman"},
        {"id": 5, "title": "Tha Carter", "artist": "Lil Wayne"},
        {"id": 6, "title": "Dedication 2", "artist": "Lil Wayne"},
        {"id": 7, "title": "Weezy vs. Wheezy", "artist": "Lil Wayne"},  # Genius only: no second source
    ]
    wiki = ["The Leak", "My Face Can't Be Felt", "Sorry 4 the Wait", "Like Father, Like Son", "Tha Carter", "Dedication 2"]
    got = um.genius_only(projects, "Lil Wayne", wiki, ["Tha Carter"], ["Dedication 2"])
    assert [p["id"] for p in got] == [1]
    assert um.genius_only(projects, "Lil Wayne", None, [], []) == []


# ---------------------------------------------------------------- list wiring

@pytest.fixture()
def cache_db(tmp_path, monkeypatch):
    engine = db._make_engine(f"sqlite:///{tmp_path / 'ext.db'}")
    SQLModel.metadata.create_all(engine)
    db.set_engine(engine)


def _cole_sources(monkeypatch, *, genius_fails=False, free=(), streaming=()):
    async def find_artist(client, name):
        return "cole"

    async def mixtapes(client, mbid):
        return COLE_MIXTAPES

    async def lookup(client, mbid):
        return {"wikidata": "Q204018", "groups": None}

    async def promo(client, mbid):
        return [g for g in COLE_EXTRA if g["promo"]]

    async def eps(client, mbid):
        return [g for g in COLE_EXTRA if not g["promo"]]

    async def qid(client, mbid):
        return "Q204018"

    async def wiki(client, q):
        return COLE_WIKI

    async def free_list(client, q):
        return list(free)

    async def projects(client, name):
        if genius_fails:
            raise genius.GeniusError("answered 403")
        return COLE_GENIUS

    async def albums(q):
        return [s.AlbumSummary(browse_id="MPREb_s", title=t, artist="J. Cole") for t in streaming if t in q]

    monkeypatch.setattr(yt, "search_albums", albums)
    monkeypatch.setattr(mb, "find_artist", find_artist)
    monkeypatch.setattr(mb, "list_mixtapes", mixtapes)
    monkeypatch.setattr(mb, "artist_lookup", lookup)
    monkeypatch.setattr(mb, "list_promo_groups", promo)
    monkeypatch.setattr(mb, "list_ep_groups", eps)
    monkeypatch.setattr(mb, "wikidata_id", qid)
    monkeypatch.setattr(wp, "enabled", lambda: True)
    monkeypatch.setattr(wp, "mixtape_list", wiki)
    monkeypatch.setattr(wp, "free_list", free_list)
    monkeypatch.setattr(genius, "artist_projects", projects)


def test_cole_list_adds_any_given_sunday_and_keeps_fakes_out(cache_db, monkeypatch):
    _cole_sources(monkeypatch)
    out = asyncio.run(unofficial.list_releases(None, "J. Cole", COLE_OFFICIAL))
    got = [r.title for r in out]
    assert set(got[:2]) == {"Truly Yours", "Truly Yours 2"}  # 2013, newest first
    assert sorted(got[2:]) == [f"Any Given Sunday #{i}" for i in range(1, 6)]
    assert not {f["title"] for f in COLE_FAKES} & set(got)


def test_new_projects_found_on_streaming_are_dropped(cache_db, monkeypatch):
    # The artist page's album list was cut short, so "Any Given Sunday #2" is not in official_titles.
    _cole_sources(monkeypatch, streaming=["Any Given Sunday #2"])
    got = {r.title for r in asyncio.run(unofficial.list_releases(None, "J. Cole", COLE_OFFICIAL))}
    assert "Any Given Sunday #2" not in got and "Any Given Sunday #1" in got


def test_genius_failure_keeps_musicbrainz_list(cache_db, monkeypatch):
    _cole_sources(monkeypatch, genius_fails=True)
    got = {r.title for r in asyncio.run(unofficial.list_releases(None, "J. Cole", COLE_OFFICIAL))}
    assert {"Truly Yours", "Truly Yours 2"} <= got  # Wikipedia alone still corroborates nothing extra here
    assert not any(t.startswith("Any Given Sunday") for t in got)


def test_genius_only_project_gets_a_genius_id(cache_db, monkeypatch):
    _cole_sources(monkeypatch, free=["The Come Up", "Lewis Street"])

    async def projects(client, name):
        return COLE_GENIUS + [{"id": 659806, "title": "Lewis Street", "year": "2020", "artist": "J. Cole",
                               "cover": "https://images.genius.com/x.jpg"}]

    monkeypatch.setattr(genius, "artist_projects", projects)
    official = [t for t in COLE_OFFICIAL if t != "Lewis Street"]
    out = {r.title: r for r in asyncio.run(unofficial.list_releases(None, "J. Cole", official))}
    assert out["Lewis Street"].id == "genius:659806"
    assert "Cole World: The Sideline Story" not in out  # an album section title does not corroborate
    assert out["Lewis Street"].artwork_url.startswith("/api/img?u=https%3A%2F%2Fimages.genius.com")


# ---------------------------------------------------------------- genius:<id> resolution

AGS1 = {"id": 11659, "title": "Any Given Sunday #1", "year": "2011", "artist": "J. Cole",
        "cover": "https://images.genius.com/c.jpg", "tracks": ["Like a Star", "Knock on Wood (Freestyle)", "Pity"]}


@pytest.fixture()
def genius_tape(cache_db, monkeypatch):
    async def album(client, album_id):
        return AGS1 if album_id == 11659 else {}

    async def no_albums(q):
        return []

    async def none(*_a, **_k):
        return []

    monkeypatch.setattr(genius, "album", album)
    monkeypatch.setattr(yt, "search_albums", no_albums)
    monkeypatch.setattr(yt, "find_full_video_candidates", none)
    monkeypatch.setattr(sc, "set_candidates", none)
    monkeypatch.setattr(sc, "track_candidates", none)


def _cand(title):
    t = s.Track.model_validate(track(f"v{abs(hash(title)) % 10**9:09d}xx", title=title, artist="J. Cole", source="youtube"))
    return um.Candidate(id=t.video_id, title=f"J. Cole - {title}", channel="Vault", duration=200, track=t)


def test_genius_id_assembles_from_genius_tracklist(genius_tape, monkeypatch):
    async def match(artist, title, length, blocked):
        assert artist == "J. Cole" and length == 0.0
        return None if title == "Pity" else _cand(title)

    monkeypatch.setattr(unofficial, "_match_track", match)
    tape = asyncio.run(unofficial._resolve(None, "genius:11659", unofficial._Transient()))
    assert (tape.id, tape.title, tape.status) == ("genius:11659", "Any Given Sunday #1", "assembled")
    assert [t.title for t in tape.tracks] == ["Like a Star", "Knock on Wood (Freestyle)"]
    assert tape.missing == ["Pity"]


def test_genius_id_prefers_a_soundcloud_set(genius_tape, monkeypatch):
    the_set = {"kind": "playlist", "id": 5, "title": "J. Cole - Any Given Sunday #1", "track_count": 3,
               "user": {"username": "jcole"}}

    async def sets(q, limit=10):
        return [the_set]

    async def set_tracks(set_id):
        return the_set, [s.Track.model_validate(track(f"sc:{i}", title=f"T{i}", source="soundcloud")) for i in range(3)]

    monkeypatch.setattr(sc, "set_candidates", sets)
    monkeypatch.setattr(sc, "set_tracks", set_tracks)
    tape = asyncio.run(unofficial._resolve(None, "genius:11659", unofficial._Transient()))
    assert tape.status == "assembled" and [t.id for t in tape.tracks] == ["sc:0", "sc:1", "sc:2"]


def test_genius_id_on_streaming_reports_the_album(genius_tape, monkeypatch):
    async def albums(q):
        return [s.AlbumSummary(browse_id="MPREb_x", title="Any Given Sunday #1", artist="J. Cole")]

    monkeypatch.setattr(yt, "search_albums", albums)
    tape = asyncio.run(unofficial._resolve(None, "genius:11659", unofficial._Transient()))
    assert (tape.status, tape.album_browse_id) == ("streaming", "MPREb_x")


def test_unofficial_route_accepts_genius_ids_only_in_shape(login, client, monkeypatch):
    login()

    async def resolve(http, tape_id):
        return s.UnofficialTape(id=tape_id, title="T", artist="A", status="not_found")

    monkeypatch.setattr(unofficial, "resolve", resolve)
    assert client.get("/api/unofficial/genius:11659").json()["id"] == "genius:11659"
    assert client.get("/api/unofficial/genius:abc").status_code == 404
    assert client.get("/api/unofficial/wiki:x").status_code == 404


# ---------------------------------------------------------------- genius client (mocked HTTP)

def test_genius_projects_exact_artist_and_cached(cache_db, monkeypatch):
    monkeypatch.setattr(genius, "GATE_SECONDS", 0)
    calls = []

    def handler(request):
        calls.append(request.url.path)
        assert "Mozilla" in request.headers["user-agent"]
        if request.url.path == "/api/search/multi":
            return httpx.Response(200, json={"response": {"sections": [{"type": "artist", "hits": [
                {"result": {"id": 9, "name": "J Cole - Kevin's heart"}}, {"result": {"id": 69, "name": "J. Cole"}}]}]}})
        assert request.url.path == "/api/artists/69/albums"
        return httpx.Response(200, json={"response": {"albums": [
            {"id": 11659, "name": "Any Given Sunday #1", "artist": {"name": "J. Cole"},
             "release_date_components": {"year": 2011}, "cover_art_url": "https://images.genius.com/c.jpg"}],
            "next_page": None}})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            first = await genius.artist_projects(c, "J. Cole")
            again = await genius.artist_projects(c, "J. Cole")
            return first, again

    first, again = asyncio.run(go())
    assert first == again == [{"id": 11659, "title": "Any Given Sunday #1", "year": "2011", "artist": "J. Cole",
                               "cover": "https://images.genius.com/c.jpg"}]
    assert len(calls) == 2  # second call from the 7-day cache
