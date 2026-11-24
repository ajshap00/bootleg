"""Background linking of imported Spotify tracks to YT Music artists: complete, paced, resumable."""
import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text
from sqlmodel import Session

from app import attribution, db
from app import schemas as s
from app import spotify_history as sh
from app.external_cache import write_cache
from app.models import TrackRow
from test_spotify_history import ext, upload


@pytest.fixture
def imported(login, client, monkeypatch):
    """Upload rows without running the job; returns a helper reading artistId per artist name."""
    login()
    monkeypatch.setattr(sh, "schedule_credits", lambda *a: None)
    monkeypatch.setattr(sh, "LOOKUP_PAUSE", 0)

    def go(*rows):
        assert upload(client, ("a.json", list(rows))).status_code == 200

    return go


def artist_ids() -> dict[str, set]:
    with Session(db.get_engine()) as session:
        out: dict[str, set] = {}
        for r in session.query(TrackRow).all():
            d = json.loads(r.data)
            out.setdefault(d["artist"], set()).add(d.get("artistId"))
        return out


def searcher(monkeypatch, known: dict[str, list[str]], looked: list[str]):
    async def search(name):
        looked.append(name)
        return [s.ArtistSummary(browse_id=f"UC{n.replace(' ', '')}", name=n) for n in known.get(name, [])]

    monkeypatch.setattr(attribution, "_search_artists", search)


def test_one_pass_links_every_artist_with_one_lookup_per_name(imported, monkeypatch):
    names = [f"Artist {i:03d}" for i in range(400)]  # more than the old 300-per-run cap
    imported(*[ext(f"Song {j}", n) for n in names for j in range(2)])
    looked: list[str] = []
    searcher(monkeypatch, {n: [n] for n in names}, looked)
    assert asyncio.run(sh.credit_artists()) == 800
    assert sorted(looked) == names  # one search per distinct name, not per track
    assert all(ids == {f"UC{n.replace(' ', '')}"} for n, ids in artist_ids().items())


def test_name_variants_match_only_inside_the_results(imported, monkeypatch):
    imported(ext("ABC", "The Jackson 5"), ext("Hustler", "50 Cent, DJ Whoo Kid"), ext("Kiss", "Hall & Oates"))
    looked: list[str] = []
    searcher(monkeypatch, {"The Jackson 5": ["Michael Jackson", "Jackson 5"], "50 Cent, DJ Whoo Kid": ["50 Cent"],
                           "Hall & Oates": ["Hall"]}, looked)
    asyncio.run(sh.credit_artists())
    ids = artist_ids()
    assert ids["The Jackson 5"] == {"UCJackson5"}
    assert ids["50 Cent, DJ Whoo Kid"] == {None}  # a joint credit is never split
    assert ids["Hall & Oates"] == {None}


def _age(key: str, **delta) -> None:
    with Session(db.get_engine()) as session:
        session.execute(text("UPDATE external_cache SET fetched_at = :t WHERE key = :k"),
                        {"t": datetime.now(timezone.utc) - timedelta(**delta), "k": key})
        session.commit()


def _retry_in_past(key: str) -> dict:
    with Session(db.get_engine()) as session:
        value = json.loads(session.execute(text("SELECT value_json FROM external_cache WHERE key = :k"),
                                           {"k": key}).scalar_one())
        value["retry"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        session.execute(text("UPDATE external_cache SET value_json = :v WHERE key = :k"),
                        {"v": json.dumps(value), "k": key})
        session.commit()
    return value


def test_misses_wait_for_their_retry_then_back_off(imported, monkeypatch):
    imported(ext("Song", "Nobody Known"))
    looked: list[str] = []
    searcher(monkeypatch, {"Nobody Known": ["Somebody Else"]}, looked)
    first = asyncio.run(sh.credit_pass())
    assert looked == ["Nobody Known"] and first.next_due is not None
    assert timedelta(hours=23) < first.next_due - datetime.now(timezone.utc) <= timedelta(days=1)
    assert asyncio.run(sh.credit_pass()).lookups == 0  # not hammered
    assert _retry_in_past("attr:artist:nobodyknown")["tries"] == 1
    searcher(monkeypatch, {"Nobody Known": ["Nobody Known"]}, looked)
    assert asyncio.run(sh.credit_pass()).credited == 1
    assert looked == ["Nobody Known", "Nobody Known"]


def test_second_miss_waits_longer(imported, monkeypatch):
    imported(ext("Song", "Nobody Known"))
    looked: list[str] = []
    searcher(monkeypatch, {"Nobody Known": ["Somebody Else"]}, looked)
    asyncio.run(sh.credit_pass())
    _retry_in_past("attr:artist:nobodyknown")
    again = asyncio.run(sh.credit_pass())
    assert again.lookups == 1 and again.next_due - datetime.now(timezone.utc) > timedelta(days=6)


def test_unversioned_miss_is_retried_at_once_and_a_new_miss_is_not(imported, monkeypatch):
    imported(ext("Song", "Elton John"), ext("Other", "Nobody Known"))
    write_cache("attr:artist:eltonjohn", {"v": None})  # upload attribution, or before the song fallback
    write_cache("attr:artist:nobodyknown", {"v": None, "retry": "2999-01-01T00:00:00+00:00", "tries": 1})
    looked: list[str] = []
    searcher(monkeypatch, {"Elton John": ["Elton John"]}, looked)
    assert asyncio.run(sh.credit_pass()).credited == 1
    assert sorted(looked) == ["Elton John", "Nobody Known"]  # both unversioned: looked up again now
    assert asyncio.run(sh.credit_pass()).lookups == 0  # the new miss carries the version: it waits


def test_errors_end_the_pass_without_caching_and_the_runner_resumes(imported, monkeypatch):
    imported(ext("A", "Chief Keef"), ext("B", "Lil Durk"), ext("C", "King Von"))
    calls: list[str] = []
    wake = asyncio.Event()

    async def search(name):
        calls.append(name)
        if len(calls) <= sh.MAX_ERRORS:
            raise RuntimeError("throttled")
        return [s.ArtistSummary(browse_id=f"UC{name.replace(' ', '')}", name=name)]

    monkeypatch.setattr(attribution, "_search_artists", search)
    first = asyncio.run(sh.credit_pass())
    assert first.failed and first.credited == 0
    assert all(ids == {None} for ids in artist_ids().values())  # nothing cached as a miss
    monkeypatch.setattr(sh, "ERROR_BACKOFF", 0.01)
    total = asyncio.run(asyncio.wait_for(sh._run(0, wake), 5))  # returns once everything is linked
    assert total == 3
    assert {n: ids for n, ids in artist_ids().items()} == {
        "Chief Keef": {"UCChiefKeef"}, "Lil Durk": {"UCLilDurk"}, "King Von": {"UCKingVon"}}


def test_startup_and_import_share_one_runner(monkeypatch):
    started: list[float] = []

    async def fake_run(delay, wake):
        started.append(delay)
        await wake.wait()
        return 0

    monkeypatch.setattr(sh, "_run", fake_run)

    async def go():
        sh.schedule_credits(90)
        await asyncio.sleep(0)
        sh.schedule_credits()  # an import while the startup run waits: wakes it, no second runner
        await asyncio.wait_for(sh._task, 1)

    asyncio.run(go())
    assert started == [90]


def test_one_failing_name_backs_off_instead_of_retrying_every_pass(imported, monkeypatch):
    imported(ext("A", "Chief Keef"), ext("B", "Broken Name"))

    async def search(name):
        if name == "Broken Name":
            raise RuntimeError("parser error")
        return [s.ArtistSummary(browse_id="UCkeef", name=name)]

    monkeypatch.setattr(attribution, "_search_artists", search)
    first = asyncio.run(sh.credit_pass())
    assert (first.errors, first.failed, first.credited) == (1, False, 1)
    assert artist_ids()["Chief Keef"] == {"UCkeef"}

    import time
    passes: list[float] = []
    real_pass = sh.credit_pass

    async def timed_pass(*a, **kw):
        passes.append(time.monotonic())
        return await real_pass(*a, **kw)

    monkeypatch.setattr(sh, "credit_pass", timed_pass)
    monkeypatch.setattr(sh, "ERROR_BACKOFF", 0.05)

    async def go():
        runner = asyncio.create_task(sh._run(0, asyncio.Event()))
        while len(passes) < 3:
            await asyncio.sleep(0.01)
        runner.cancel()

    asyncio.run(asyncio.wait_for(go(), 5))
    assert passes[1] - passes[0] >= 0.05 and passes[2] - passes[1] >= 0.1  # doubling, not a fixed retry


def test_sleeping_runner_wakes_for_a_new_import(imported, client, monkeypatch):
    imported(ext("Song", "Nobody Known"))
    looked: list[str] = []
    searcher(monkeypatch, {"Chief Keef": ["Chief Keef"]}, looked)

    async def go():
        wake = asyncio.Event()
        runner = asyncio.create_task(sh._run(0, wake))
        for _ in range(50):  # first pass: one miss, then asleep until its retry (a day away)
            await asyncio.sleep(0.01)
            if looked:
                break
        await asyncio.sleep(0.05)
        assert not runner.done()
        await asyncio.to_thread(upload, client, ("b.json", [ext("Other", "Chief Keef")]))
        wake.set()
        for _ in range(100):
            await asyncio.sleep(0.01)
            if artist_ids().get("Chief Keef") == {"UCChiefKeef"}:
                break
        alive = not runner.done()
        runner.cancel()
        return alive

    assert asyncio.run(go())
    assert looked == ["Nobody Known", "Chief Keef"]
    assert artist_ids()["Chief Keef"] == {"UCChiefKeef"}


def song_searcher(monkeypatch, songs: dict[str, list[tuple[str, list[tuple[str, str]]]]], queries: list[str]):
    """YT Music song search: query -> [(title, [(artist name, browseId)])]."""
    async def search(query):
        queries.append(query)
        return [{"title": t, "artists": [{"name": n, "id": i} for n, i in arts]} for t, arts in songs.get(query, [])]

    monkeypatch.setattr(sh, "_search_songs", search)


def test_song_fallback_credits_plausible_names_only(imported, monkeypatch):
    imported(ext("Ex-Factor", "Ms. Lauryn Hill"), ext("Number One", "Pharrell Williams"),
             ext("Onna Come Up (feat. G Herbo) [Remix]", "Lil Eazzyy"),
             ext("Who Says", "Selena Gomez & The Scene"), ext("Black Friday", "The Kendrick"),
             ext("Robbery", "50 Cent, DJ Whoo Kid"), ext("My Youth", "Time Is Yours"),
             ext("Happy", "Pharrell Wannabe"))
    looked: list[str] = []
    searcher(monkeypatch, {"Pharrell Williams": ["Pharrell", "N.E.R.D."], "Ms. Lauryn Hill": ["Fugees"],
                           "Pharrell Wannabe": ["Someone"]}, looked)
    queries: list[str] = []
    song_searcher(monkeypatch, {
        "Ex-Factor Ms. Lauryn Hill": [("Ex-Factor", [("Lauryn Hill", "UClauryn")])],
        "Number One Pharrell Williams": [("Number One (feat. Kanye West)", [("Pharrell", "UCPharrell")])],
        "Onna Come Up (feat. G Herbo) [Remix] Lil Eazzyy": [
            ("Onna Come Up [Remix] (feat. G Herbo)", [("Lil Eazzyy", "UCeazzyy")])],
        "Who Says Selena Gomez & The Scene": [("Who Says", [("Selena Gomez", "UCselena")])],
        "Black Friday The Kendrick": [("Black Friday", [("Kendrick Lamar", "UCkendrick")])],  # not "The Kendrick"
        "Robbery 50 Cent, DJ Whoo Kid": [("How to Rob", [("50 Cent", "UC50")])],  # title differs
        "My Youth Time Is Yours": [("Time Of Your Song", [("Matisyahu", "UCm")])],
        # a shorter form the artist search did not list is not enough
        "Happy Pharrell Wannabe": [("Happy", [("Pharrell", "UCPharrell")])],
    }, queries)
    asyncio.run(sh.credit_artists())
    ids = artist_ids()
    assert ids["Ms. Lauryn Hill"] == {"UClauryn"}
    assert ids["Pharrell Williams"] == {"UCPharrell"}  # shorter form, and the artist search listed it
    assert ids["Lil Eazzyy"] == {"UCeazzyy"}  # same title once "(feat. ...)" is dropped
    assert ids["Selena Gomez & The Scene"] == {"UCselena"}  # first name of a joint credit
    for name in ("The Kendrick", "50 Cent, DJ Whoo Kid", "Time Is Yours", "Pharrell Wannabe"):
        assert ids[name] == {None}, name
    cached = json.loads(_cache_value("attr:artist:pharrellwilliams"))
    assert cached["v"] == {"name": "Pharrell", "id": "UCPharrell"}
    assert json.loads(_cache_value("attr:artist:thekendrick"))["m"] == sh.MISS_VERSION


def _cache_value(key: str) -> str:
    with Session(db.get_engine()) as session:
        return session.execute(text("SELECT value_json FROM external_cache WHERE key = :k"), {"k": key}).scalar_one()


def test_failed_song_search_caches_no_miss(imported, monkeypatch):
    imported(ext("Song", "Nobody Known"))
    searcher(monkeypatch, {"Nobody Known": ["Somebody Else"]}, [])

    async def broken(_query):
        raise RuntimeError("Expecting value")

    monkeypatch.setattr(sh, "_search_songs", broken)
    result = asyncio.run(sh.credit_pass())
    assert result.errors == 1 and result.credited == 0
    with Session(db.get_engine()) as session:
        assert session.execute(text("SELECT COUNT(*) FROM external_cache WHERE key = 'attr:artist:nobodyknown'")
                               ).scalar_one() == 0


def test_short_names_are_looked_up_under_their_own_key(imported, monkeypatch):
    imported(ext("BURN", "¥$"), ext("Song", "S"))
    write_cache("attr:artist:s", {"v": {"name": "S", "id": "UCs"}})  # the artist "S", not "¥$"
    looked: list[str] = []
    searcher(monkeypatch, {"¥$": ["S", "¥$"]}, looked)
    asyncio.run(sh.credit_artists())
    ids = artist_ids()
    assert ids["¥$"] == {"UC¥$"} and ids["S"] == {"UCs"}
    assert looked == ["¥$"]
    assert json.loads(_cache_value("attr:artist:¥$"))["v"]["id"] == "UC¥$"
    assert json.loads(_cache_value("attr:artist:s"))["v"]["id"] == "UCs"  # untouched


def test_each_retry_searches_the_next_titles(imported, monkeypatch):
    from test_spotify_history import NOW

    twice = [ext(f"T{i}", "Rare Name", at=NOW - timedelta(days=d)) for i in range(4) for d in (1, 2)]
    imported(*twice, ext("T4", "Rare Name"))  # the least played title: not among the first searches
    searcher(monkeypatch, {"Rare Name": ["Other"]}, [])
    queries: list[str] = []
    song_searcher(monkeypatch, {"T4 Rare Name": [("T4", [("Rare Name", "UCrare")])]}, queries)
    asyncio.run(sh.credit_pass())
    assert len(queries) == sh.FALLBACK_TITLES and artist_ids()["Rare Name"] == {None}
    _retry_in_past("attr:artist:rarename")
    asyncio.run(sh.credit_pass())
    assert len(set(queries)) == len(queries) > sh.FALLBACK_TITLES  # new titles, none asked twice
    assert artist_ids()["Rare Name"] == {"UCrare"}
