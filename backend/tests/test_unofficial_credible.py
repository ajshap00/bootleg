"""Which MusicBrainz mixtapes count as real: release status, Wikipedia cross-reference, matching."""
import asyncio
import dataclasses

import httpx
import pytest
from sqlmodel import SQLModel

from app import db
from app import musicbrainz as mb
from app import unofficial_match as um
from app import wikipedia as wp


def rg(title, statuses, date="2010-01-01", id_=None):
    return {"id": id_ or title, "title": title, "primary-type": "Album", "first-release-date": date,
            "statuses": list(statuses)}


def titles(groups):
    return [g["title"] for g in groups]


# ---------------------------------------------------------------- matching

@pytest.mark.parametrize("a,b", [
    ("The Leek, Vol. 2", "The Leek (Vol. 2)"),
    ("The GloFiles, Pt. 1", "The Glo Files Pt. 1"),
    ("Run-On Sentences: Volume 1", "Run-On Sentences: Vol. 1"),
    ("Bang, Part Two", "Bang, Pt. 2"),
    ("The Come Up Mixtape Vol. 1", "The Come Up"),
    ("Dedication #1 (Gangsta Grillz)", "The Dedication"),
    ("But My Mackin’ Ain’t Easy", "But My Mackin' Ain't Easy"),
    ("D‐Day: A Gangsta Grillz Mixtape", "D-Day: A Gangsta Grillz Mixtape"),
    ("Back From the Dead", "Back from the Dead"),
    ("SQ7", "SQ7 (10,000 Bars)"),
])
def test_same_tape(a, b):
    assert um.same_tape(a, b)


@pytest.mark.parametrize("a,b", [
    ("The Leek, Vol. 1", "The Leek (Vol. 2)"),
    ("Dedication 2", "The Dedication"),
    ("Bang", "Bang, Part Two"),
    ("Heartbreak Drake", "Comeback Season"),
    ("", "Anything"),
])
def test_different_tape(a, b):
    assert not um.same_tape(a, b)


# ---------------------------------------------------------------- status-only fallback (no Wikipedia list)

def test_status_fallback_keeps_official_promotion_withdrawn_only():
    groups = [
        rg("Real Tape", ["Official"]),
        rg("Promo Tape", ["Promotion"]),
        rg("Pulled Tape", ["Withdrawn"]),
        rg("Mixed Tape", ["Bootleg", "Official"]),
        rg("Fan Comp", ["Bootleg"]),
        rg("No Status Comp", [""]),
        rg("No Releases", []),
    ]
    kept = titles(um.filter_release_groups(groups, []))
    assert sorted(kept) == ["Mixed Tape", "Promo Tape", "Pulled Tape", "Real Tape"]


def test_dedupe_prefers_the_official_twin():
    groups = [rg("SQ3", [""], "2002", id_="loose"), rg("SQ3", ["Official"], "2002", id_="real")]
    assert [g["id"] for g in um.filter_release_groups(groups, [])] == ["real"]


# ---------------------------------------------------------------- with a Wikipedia list

def test_wikipedia_list_is_the_whitelist():
    wiki = ["Room for Improvement", "Comeback Season", "The Suffix", "So Far Gone"]
    groups = [
        rg("Room for Improvement", ["Official", "Promotion"], "2006"),
        rg("Comeback Season", ["Official"], "2007"),
        rg("Suffix", [""], "2005"),                      # no status, but Wikipedia lists it
        rg("Heartbreak Drake", ["Official"], "2008"),     # MusicBrainz says Official; not on Wikipedia
        rg("So Far Gone", ["Bootleg"], "2009"),           # listed title, but only a bootleg pressing
    ]
    kept = titles(um.filter_release_groups(groups, ["Comeback Season"], wiki))
    assert kept == ["Room for Improvement", "Suffix"]


def test_empty_wikipedia_list_differs_from_none():
    groups = [rg("Real Tape", ["Official"])]
    assert titles(um.filter_release_groups(groups, [], None)) == ["Real Tape"]
    assert titles(um.filter_release_groups(groups, [], [])) == []


# ---------------------------------------------------------------- wikitext parsing

DISCOGRAPHY = """
==Albums==
===Studio albums===
{| class="wikitable plainrowheaders"
! scope="col" | Title
|-
! scope="row" | ''[[Thank Me Later]]''
|
* Released: June 15, 2010<ref>{{cite web|title=Thank Me Later|url=http://example.com}}</ref>
|}

===Mixtapes===
{| class="wikitable plainrowheaders" style="text-align:center;"
|+ List of mixtapes
! scope="col" rowspan="2" | Title
! scope="col" | [[Billboard 200|{{abbr|US|United States}}]]<br /><ref name="US"/>
|-
! scope="row" | ''[[Room for Improvement (mixtape)|Room for Improvement]]''<ref name="rfi">{{cite web|title=''Fake Italic''|url=http://x}}</ref>
|
* Released: February 14, 2006
* Label: Independent
| —
|-
! scope="row"| ''Bang''<br /><span style="font-size:85%;">(with [[Sqad Up]])</span>
|
* Released: 2011<ref>{{cite web|url=http://www.datpiff.com/x|title=Bang|work=DatPiff}}</ref>
|-
! scope="row"| ''But My Mackin' Ain't Easy''<br />{{small|(as Easy Mac)}}
|
* Released: 2007
|-
! scope="row"| ''[[Faces (mixtape)|Faces]]''
|}

===Compilation mixtapes===
* ''[[Feed the Streets]]'' (2015)
* ''Faces'' (2014)

==EPs==
{| class="wikitable plainrowheaders"
! scope="row"| ''[[Truly Yours (EP)|Truly Yours]]''
|}

==Singles==
{| class="wikitable plainrowheaders"
! scope="row"| "Best I Ever Had"
| ''[[So Far Gone (mixtape)|So Far Gone]]''
|}

==Guest appearances==
* ''Not A Release'' should be ignored
"""

ARTIST_PAGE = """
==Career==
===2006–2007: Mixtapes and collaborations===
In 2006 he released ''Dedication 2'' to acclaim.
==Discography==
{{Main|Lil Wayne albums discography|Lil Wayne singles discography|Lil Wayne videography}}
{{see also|Hot Boys discography}}
'''Solo studio albums'''
*''[[Tha Carter]]'' (2004)
"""


def test_mixtape_titles_from_tables_and_lists():
    got = wp.mixtape_titles(DISCOGRAPHY)
    assert got == ["Thank Me Later", "Room for Improvement", "Bang", "But My Mackin' Ain't Easy", "Faces",
                   "Feed the Streets", "Truly Yours"]


def test_artist_page_without_mixtape_list_is_none():
    assert wp.mixtape_titles(ARTIST_PAGE) is None
    assert wp.mixtape_titles("==Albums==\n* ''One''") is None


def test_discography_hops():
    assert wp.discography_links(ARTIST_PAGE) == ["Lil Wayne albums discography"]
    assert wp.pick_discography_titles(["J. Cole discography", "J. Cole production discography", ""]) == [
        "J. Cole discography"]


# ---------------------------------------------------------------- network (mocked)

@pytest.fixture()
def cache_db(tmp_path, monkeypatch):
    engine = db._make_engine(f"sqlite:///{tmp_path / 'ext.db'}")
    SQLModel.metadata.create_all(engine)
    db.set_engine(engine)
    monkeypatch.setattr(mb, "GATE_SECONDS", 0)
    monkeypatch.setattr(mb, "BACKOFF_SECONDS", 0)


def _contact(monkeypatch, value):
    monkeypatch.setattr(wp, "settings", dataclasses.replace(wp.settings, wiki_contact=value))


def _run(handler, coro_fn):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            return await coro_fn(c)
    return asyncio.run(go())


def _wikimedia(calls):
    def handler(request):
        calls.append(request)
        p = request.url.params
        assert "contact@example.org" in request.headers["user-agent"]
        if request.url.host == "www.wikidata.org":
            if p["ids"] == "Q1":
                return httpx.Response(200, json={"entities": {"Q1": {
                    "claims": {"P358": [{"mainsnak": {"datavalue": {"value": {"id": "Q2"}}}},
                                        {"mainsnak": {"datavalue": {"value": {"id": "Q3"}}}}]},
                    "sitelinks": {"enwiki": {"title": "Lil Wayne"}}}}})
            return httpx.Response(200, json={"entities": {
                "Q2": {"sitelinks": {"enwiki": {"title": "Lil Wayne discography"}}},
                "Q3": {"sitelinks": {"enwiki": {"title": "Lil Wayne production discography"}}}}})
        page = p["page"]
        if page == "Lil Wayne discography":  # redirects to the artist article
            return httpx.Response(200, json={"parse": {"title": "Lil Wayne", "wikitext": ARTIST_PAGE}})
        if page == "Lil Wayne albums discography":
            return httpx.Response(200, json={"parse": {"title": page, "wikitext": DISCOGRAPHY}})
        return httpx.Response(200, json={"error": {"code": "missingtitle"}})
    return handler


def test_mixtape_list_follows_hatnote_and_caches(cache_db, monkeypatch):
    _contact(monkeypatch, "contact@example.org")
    calls = []
    got = _run(_wikimedia(calls), lambda c: wp.mixtape_list(c, "Q1"))
    assert "Room for Improvement" in got
    pages = [r.url.params.get("page") for r in calls if r.url.host == "en.wikipedia.org"]
    assert pages == ["Lil Wayne discography", "Lil Wayne albums discography"]
    n = len(calls)
    assert _run(_wikimedia(calls), lambda c: wp.mixtape_list(c, "Q1")) == got
    assert len(calls) == n  # served from ExternalCache


def test_mixtape_list_off_without_contact(cache_db, monkeypatch):
    _contact(monkeypatch, "")
    calls = []
    assert _run(_wikimedia(calls), lambda c: wp.mixtape_list(c, "Q1")) is None
    assert calls == []


def test_mixtape_list_refusal_raises_and_is_not_cached(cache_db, monkeypatch):
    _contact(monkeypatch, "contact@example.org")
    with pytest.raises(wp.WikipediaError):
        _run(lambda r: httpx.Response(403, text="Please respect our robot policy"),
             lambda c: wp.mixtape_list(c, "Q1"))
    assert mb.read_cache("wiki:mixtapes:v1:Q1") is None


def test_list_mixtapes_groups_from_group_browse_statuses_from_releases(cache_db):
    g1 = {"id": "g1", "title": "Comeback Season", "primary-type": "Album", "first-release-date": "2007"}
    g2 = {"id": "g2", "title": "Fan Comp", "primary-type": "Album"}
    other = {"id": "g3", "title": "Someone Else's Remix Album", "primary-type": "Album"}

    paths = []

    def handler(request):
        paths.append(request.url.path)
        if request.url.path == "/ws/2/artist/artist-1":  # the lookup lists the groups (fewer than 25)
            assert request.url.params["inc"] == "url-rels+release-groups"
            assert request.url.params["type"] == "mixtape/street"
            return httpx.Response(200, json={"relations": [], "release-groups": [g1, g2]})
        assert request.url.path == "/ws/2/release"
        assert request.url.params["inc"] == "release-groups"
        return httpx.Response(200, json={"release-count": 4, "releases": [
            {"status": "Official", "release-group": g1}, {"status": None, "release-group": g1},
            {"status": "Bootleg", "release-group": g2}, {"status": "Official", "release-group": other}]})

    got = _run(handler, lambda c: mb.list_mixtapes(c, "artist-1"))
    assert got == [
        {"id": "g1", "title": "Comeback Season", "primary-type": "Album", "first-release-date": "2007",
         "statuses": ["Official", ""]},
        {"id": "g2", "title": "Fan Comp", "primary-type": "Album", "first-release-date": "", "statuses": ["Bootleg"]},
    ]
    assert paths == ["/ws/2/artist/artist-1", "/ws/2/release"]  # no release-group browse
    assert _run(handler, lambda c: mb.wikidata_id(c, "artist-1")) is None
    assert len(paths) == 2  # the wikidata link came with the same (cached) lookup


def test_list_mixtapes_browses_groups_when_the_lookup_may_be_cut(cache_db):
    many = [{"id": f"g{i}", "title": f"Tape {i}", "primary-type": "Album"} for i in range(mb.LOOKUP_GROUPS_MAX)]
    browsed = many + [{"id": "g99", "title": "Tape 99", "primary-type": "Album"}]
    paths = []

    def handler(request):
        paths.append(request.url.path)
        if request.url.path.startswith("/ws/2/artist/"):
            return httpx.Response(200, json={"relations": [], "release-groups": many})
        if request.url.path == "/ws/2/release-group":
            return httpx.Response(200, json={"release-group-count": len(browsed), "release-groups": browsed})
        return httpx.Response(200, json={"release-count": 0, "releases": []})

    got = _run(handler, lambda c: mb.list_mixtapes(c, "artist-2"))
    assert [g["id"] for g in got] == [g["id"] for g in browsed]
    assert paths == ["/ws/2/artist/artist-2", "/ws/2/release-group", "/ws/2/release"]


def test_wikidata_id_from_url_rels(cache_db):
    rels = {"relations": [{"type": "discogs", "url": {"resource": "https://www.discogs.com/artist/1"}},
                          {"type": "wikidata", "url": {"resource": "https://www.wikidata.org/wiki/Q204018"}}]}
    assert _run(lambda r: httpx.Response(200, json=rels), lambda c: mb.wikidata_id(c, "m1")) == "Q204018"
    assert _run(lambda r: httpx.Response(200, json={"relations": []}), lambda c: mb.wikidata_id(c, "m2")) is None
