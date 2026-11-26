"""Song-level genres: taxonomy, Last.fm tag mapping, the strict mix fit rule, the mocked Last.fm client
and its cache, and the background tagger."""
import asyncio
from datetime import timedelta

import httpx
import pytest

from app import genre_taxonomy as tx
from app import lastfm, song_genres
from app.external_cache import write_cache
from app.models import utcnow
from app.song_genres import SongGenres, fits, map_tags, resolve

# ---------------------------------------------------------------- taxonomy


def test_normalization_and_aliases():
    for raw in ("hip-hop", "hiphop", "Hip Hop", "HIP_HOP", " hip  hop ", "rap", "Hip-Hop/Rap"):
        assert tx.canonical(raw) == "hip hop", raw
    for raw in ("rnb", "r&b", "R & B", "rhythm and blues", "RnB"):
        assert tx.canonical(raw) == "r&b", raw
    assert tx.canonical("Synthpop") == tx.canonical("synth-pop") == "synth pop"
    assert tx.canonical("Neo-Soul") == "neo soul"
    assert tx.canonical("Norteño") == "norteno"
    assert tx.canonical("dirty south") == "southern hip hop"
    assert tx.canonical("experimental hip hop") == "experimental hip hop"
    assert tx.canonical("abstract hip hop") == "alternative hip hop"
    assert tx.canonical("detroit trap") == "trap"
    assert tx.canonical("latin trap") == "trap latino" and tx.root("trap latino") == "latin"
    assert tx.canonical("hybrid trap") == "edm"  # the EDM genre, not rap
    assert tx.canonical("funk rock") == "rock"  # longest known trailing words


def test_non_genre_tags_are_ignored():
    for raw in ("seen live", "favorites", "female vocalists", "2010s", "00s", "chill vibes", "eminem",
                "awesome", "best of indie", "", None, "love", "sad"):
        assert tx.canonical(raw) is None, raw


def test_tree_is_consistent():
    brief = {"trap", "pop rap", "east coast hip hop", "west coast hip hop", "southern hip hop", "conscious hip hop",
             "boom bap", "drill", "cloud rap", "rage", "plugg", "jazz rap", "alternative hip hop", "gangsta rap",
             "emo rap"}
    assert brief <= tx.descendants("hip hop")
    assert {"contemporary r&b", "alternative r&b", "neo soul", "90s r&b"} <= tx.descendants("r&b")
    assert {"dance pop", "indie pop", "synth pop"} <= tx.descendants("pop")
    assert {"hip hop", "r&b", "soul", "pop", "rock", "electronic", "latin", "afrobeats", "reggae", "jazz",
            "country", "metal", "funk"} <= tx.TOP_LEVEL
    for g in tx.GENRES:  # every chain ends at a top-level genre: no cycles
        chain = tx.ancestors(g)
        assert len(chain) == len(set(chain)) and (not chain or chain[-1] in tx.TOP_LEVEL)
    assert set(tx.ALIASES.values()) <= tx.GENRES
    assert tx.ancestors("uk drill") == ["drill", "hip hop"] and tx.root("uk drill") == "hip hop"
    assert tx.within("trap metal", "hip hop") and not tx.within("hip hop", "trap")
    assert len(tx.GENRES) > 250


# ---------------------------------------------------------------- tag mapping and fit

RAP_GOD = [("rap", 100), ("Hip-Hop", 64), ("eminem", 41), ("hip hop", 30), ("fast", 18), ("pop rap", 4), ("2013", 3)]
ZOINKYS = [("hip-hop", 100), ("rap", 75), ("future", 50), ("Atlanta", 12)]
GOOSEBUMPS = [("trap", 100), ("hip-hop", 70), ("travis scott", 52), ("rap", 40)]


def test_map_tags_threshold_and_merge():
    # Below 20% of the top tag drops out ("pop rap" at 4); "rap" and "Hip-Hop" merge by max, not sum.
    assert map_tags(RAP_GOD) == [("hip hop", 1.0)]
    assert map_tags([("seen live", 100), ("trap", 25), ("rap", 10)]) == [("trap", 0.25)]
    assert map_tags([]) == [] and map_tags(None) == []
    assert map_tags([("rnb", 100), ("neo-soul", 50), ("Neo Soul", 90)]) == [("r&b", 1.0), ("neo soul", 0.9)]


def test_brief_examples():
    rap_god = resolve(RAP_GOD, None, ["pop rap", "hip hop"])  # track tags win over the artist's genres
    assert rap_god.source == "track" and not fits("pop rap", rap_god) and fits("hip hop", rap_god)
    zoinkys = resolve(ZOINKYS, None, ["trap"])
    assert not fits("trap", zoinkys) and fits("hip hop", zoinkys)
    goose = resolve(GOOSEBUMPS, None, None)
    assert fits("trap", goose) and fits("hip hop", goose) and not fits("pop rap", goose)


def test_artist_fallback_only_makes_broad_genres():
    # No usable track tags: Last.fm artist tags, then MusicBrainz, at reduced weight.
    sg = resolve([("seen live", 100)], [("trap", 100), ("rap", 90)], ["pop"])
    assert sg.source == "artist" and dict(sg.genres) == {"trap": 0.5, "hip hop": 0.45}
    assert fits("hip hop", sg) and not fits("trap", sg)
    mb = resolve(None, [], ["trap", "pop rap", "contemporary r&b"])
    assert mb.source == "artist" and fits("hip hop", mb) and fits("r&b", mb)
    assert not fits("trap", mb) and not fits("pop rap", mb) and not fits("contemporary r&b", mb) and not fits("pop", mb)
    assert resolve(None, None, None) is None and not fits("hip hop", None)
    # A weak artist tag (24% of the top one -> 0.12 at artist weight) does not make an r&b song.
    kanye = resolve([], [("Hip-Hop", 100), ("rnb", 24)], None)
    assert fits("hip hop", kanye) and not fits("r&b", kanye)
    assert song_genres.counted(mb) == [("hip hop", 0.5), ("r&b", 0.4)]


def test_weak_track_tag_does_not_fit():
    sg = resolve([("hip-hop", 100), ("trap", 25)], None, None)
    assert dict(sg.genres) == {"hip hop": 1.0, "trap": 0.25}
    assert not fits("trap", sg)  # under FIT_MIN


# ---------------------------------------------------------------- Last.fm client (mocked) and cache


class FakeLastfm:
    def __init__(self, answers):
        self.answers = answers  # (method, artist, track) -> (status, json)
        self.calls = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        p = dict(request.url.params)
        assert request.headers["user-agent"] == lastfm.USER_AGENT and p["autocorrect"] == "1" and p["format"] == "json"
        key = (p["method"], p.get("artist"), p.get("track"))
        self.calls.append(key)
        status, body = self.answers.get(key, (200, {"error": 6, "message": "Track not found"}))
        return httpx.Response(status, json=body)


@pytest.fixture()
def fake(monkeypatch, client):
    def install(answers):
        f = FakeLastfm(answers)
        monkeypatch.setattr(lastfm, "enabled", lambda: True)
        monkeypatch.setattr(lastfm, "_bucket", {"tokens": 100.0, "at": 0.0})
        monkeypatch.setattr(lastfm, "_TRANSPORT", httpx.MockTransport(f))
        monkeypatch.setattr(lastfm, "_http", None)
        return f
    return install


def tags_json(*pairs, single=False):
    rows = [{"name": n, "count": str(c), "url": "x"} for n, c in pairs]
    return {"toptags": {"tag": rows[0] if single else rows, "@attr": {}}}


def test_parse_tags_shapes():
    assert lastfm.parse_tags(tags_json(("trap", 100), ("rap", "40"))) == [("trap", 100), ("rap", 40)]
    assert lastfm.parse_tags(tags_json(("trap", 7), single=True)) == [("trap", 7)]
    assert lastfm.parse_tags({"toptags": {"@attr": {}}}) == [] and lastfm.parse_tags(None) == []
    assert lastfm.parse_tags(tags_json(("zero", 0), ("bad", "x"))) == []


def test_song_genres_fetches_and_caches(fake):
    f = fake({
        ("track.gettoptags", "Eminem", "Rap God"): (200, tags_json(*RAP_GOD)),
        ("track.gettoptags", "Future", "Mystery"): (200, tags_json(("seen live", 100))),
        ("artist.gettoptags", "Future", None): (200, tags_json(("trap", 100), ("hip-hop", 80))),
    })
    assert asyncio.run(song_genres.song_genres("Eminem", "Rap God (feat. Nobody)")) == [("hip hop", 1.0)]
    assert asyncio.run(song_genres.song_genres("Eminem", "Rap God")) == [("hip hop", 1.0)]  # cached: same song key
    # No usable track tag: the artist's tags, at half weight.
    assert asyncio.run(song_genres.song_genres("Future", "Mystery")) == [("trap", 0.5), ("hip hop", 0.4)]
    asyncio.run(song_genres.song_genres("Future", "Mystery"))
    assert f.calls == [("track.gettoptags", "Eminem", "Rap God"), ("track.gettoptags", "Future", "Mystery"),
                       ("artist.gettoptags", "Future", None)]
    hit = song_genres.cached_many([("Eminem", "Rap God"), ("Future feat. X", "Mystery"), ("Nobody", "Nothing")])
    assert hit[lastfm.song_key("Eminem", "Rap God")].source == "track"
    assert hit[lastfm.song_key("Future", "Mystery")].source == "artist"
    assert hit[lastfm.song_key("Nobody", "Nothing")] is None


def test_not_found_is_a_short_lived_miss_and_errors_are_not_cached(fake):
    f = fake({("track.gettoptags", "Down", "Song"): (503, {"message": "busy"})})
    assert asyncio.run(lastfm.track_top_tags("Gone", "Song")) == []  # error 6: a miss, cached
    assert lastfm.read_many([lastfm.track_cache_key("Gone", "Song")])[lastfm.track_cache_key("Gone", "Song")] == []
    with pytest.raises(lastfm.LastfmError):
        asyncio.run(lastfm.track_top_tags("Down", "Song"))
    assert lastfm.read_many([lastfm.track_cache_key("Down", "Song")])[lastfm.track_cache_key("Down", "Song")] is None
    # A miss expires after MISS_TTL, found tags after TTL.
    from sqlmodel import Session

    from app.db import get_engine
    from app.models import ExternalCache

    write_cache(lastfm.track_cache_key("Old", "Hit"), {"v": [["trap", 100]]})
    with Session(get_engine()) as session:
        for key, age in ((lastfm.track_cache_key("Gone", "Song"), timedelta(days=8)),
                         (lastfm.track_cache_key("Old", "Hit"), timedelta(days=30))):
            row = session.get(ExternalCache, key)
            row.fetched_at = utcnow() - age
            session.add(row)
        session.commit()
    got = lastfm.read_many([lastfm.track_cache_key("Gone", "Song"), lastfm.track_cache_key("Old", "Hit")])
    assert got == {lastfm.track_cache_key("Gone", "Song"): None, lastfm.track_cache_key("Old", "Hit"): [("trap", 100)]}
    assert len(f.calls) == 2


def test_bad_key_and_rate_limit_pause_calls(fake, monkeypatch):
    f = fake({("track.gettoptags", "A", "B"): (403, {"error": 10, "message": "Invalid API key"})})
    with pytest.raises(lastfm.LastfmError) as err:
        asyncio.run(lastfm.track_top_tags("A", "B"))
    assert "api_key" not in str(err.value)
    with pytest.raises(lastfm.LastfmError, match="paused"):
        asyncio.run(lastfm.track_top_tags("C", "D"))
    assert len(f.calls) == 1
    monkeypatch.setattr(lastfm, "_paused_until", 0.0)
    fake({("track.gettoptags", "A", "B"): (429, {"error": 29, "message": "Rate limit exceeded"})})
    with pytest.raises(lastfm.LastfmError):
        asyncio.run(lastfm.track_top_tags("A", "B"))
    assert lastfm._paused_until > 0


def test_transport_error_never_shows_the_url(fake, monkeypatch):
    def boom(request):
        raise httpx.ConnectError(f"cannot reach {request.url}")

    fake({})
    monkeypatch.setattr(lastfm, "_TRANSPORT", httpx.MockTransport(boom))
    with pytest.raises(lastfm.LastfmError) as err:
        asyncio.run(lastfm.track_top_tags("A", "B"))
    assert str(err.value) == "Last.fm track.gettoptags: ConnectError"


def test_no_key_means_no_calls(client):
    assert not lastfm.enabled()
    with pytest.raises(lastfm.LastfmError):
        asyncio.run(lastfm.fetch_track_tags("A", "B"))
    assert asyncio.run(song_genres.song_genres("A", "B")) == []  # cache only: nothing known
    assert song_genres.start() is None and song_genres.settled()


# ---------------------------------------------------------------- background tagging


def test_worker_tags_front_queue_then_top_songs(fake, monkeypatch, login):
    from conftest import track
    from test_taste import NOW, play, put

    RECENT = NOW - timedelta(days=2)

    login()
    a = track("toptrack001", title="Top Song", artist="Top Artist")
    b = track("tagged00001", title="Tagged", artist="Top Artist")
    put(a, b)
    play(a, n=5, at=RECENT)
    play(b, n=2, at=RECENT)
    write_cache(lastfm.track_cache_key("Top Artist", "Tagged"), {"v": [["trap", 100]]})  # done already
    f = fake({("track.gettoptags", "Top Artist", "Top Song"): (200, tags_json(("trap", 100)))})
    monkeypatch.setattr(song_genres, "BACKFILL", True)
    song_genres.reset()
    assert not song_genres.settled()
    song_genres.enqueue([("Radio Artist", "Radio Song"), ("Radio Artist", "Radio Song")])

    async def run():
        task = asyncio.create_task(song_genres.run_forever())
        for _ in range(200):
            await asyncio.sleep(0.01)
            done = lastfm.read_many([lastfm.track_cache_key("Top Artist", "Top Song")])
            if song_genres.settled() and len(f.calls) >= 3 and any(v is not None for v in done.values()):
                break
        task.cancel()

    asyncio.run(run())
    # Radio song first (not found: its artist next), then the untagged top song; the tagged one is skipped.
    assert f.calls == [("track.gettoptags", "Radio Artist", "Radio Song"), ("artist.gettoptags", "Radio Artist", None),
                       ("track.gettoptags", "Top Artist", "Top Song")]
    assert song_genres.settled()
    hit = song_genres.cached_many([("Top Artist", "Top Song")])
    assert fits("trap", hit[lastfm.song_key("Top Artist", "Top Song")])


def test_full_title_is_tried_when_the_bare_title_has_no_tags(fake):
    full = "Bad and Boujee (feat. Lil Uzi Vert)"
    f = fake({("track.gettoptags", "Migos", "Bad and Boujee"): (200, tags_json()),
              ("track.gettoptags", "Migos", full): (200, tags_json(("trap", 100), ("rap", 64)))})
    assert asyncio.run(lastfm.fetch_track_tags("Migos", full)) == [("trap", 100), ("rap", 64)]
    assert f.calls == [("track.gettoptags", "Migos", "Bad and Boujee"), ("track.gettoptags", "Migos", full)]


def test_httpx_log_lines_hide_the_key():
    import logging

    record = logging.LogRecord("httpx", logging.INFO, "x", 1, "HTTP Request: GET %s", ("https://h/2.0/?a=1&api_key=SECRET123&b=2",), None)
    for flt in logging.getLogger("httpx").filters:
        flt.filter(record)
    assert "SECRET123" not in record.getMessage() and "api_key=***" in record.getMessage()