"""Unofficial-release matching rules (pure) and the MusicBrainz artist mapping (mocked HTTP)."""
import asyncio

import httpx
import pytest
from sqlmodel import SQLModel

from app import db
from app import musicbrainz as mb
from app import unofficial_match as um
from app.unofficial_match import Candidate


def cand(title, channel="Artist", duration=3000.0):
    return Candidate(id="v", title=title, channel=channel, duration=duration)


def full(tape, video, artist="Chief Keef", total=3000.0, channel="", duration=None):
    c = cand(video, channel or artist, total if duration is None else duration)
    return um.full_video_reject(tape, artist, total, c)


def test_toks_normalization():
    assert um.toks("Dedication Two") == ["dedication", "2"]
    assert um.toks("Bang, Part Two") == ["bang", "pt", "2"]
    assert um.toks("Volume 3") == ["vol", "3"]
    assert um.toks("K.I.D.S.") == ["kids"]
    assert um.toks("Don't Stop") == ["dont", "stop"]


def test_full_video_accepts_and_normalizes():
    assert full("K.I.D.S.", "Mac Miller - KIDS (Full Mixtape)", artist="Mac Miller") is None
    assert full("Dedication 2", "Lil Wayne - Dedication Two [Full Mixtape]", artist="Lil Wayne") is None
    assert full("Bang, Part Two", "Chief Keef - Bang Pt. 2 Full Mixtape") is None
    assert full("The Drought", "Lil Wayne Drought (full)", artist="Lil Wayne") is None  # stop word dropped


def test_full_video_rejects():
    assert full("Almighty DP", "Chief Keef - Finally Rich") == "title"
    assert full("Da Drought", "Lil Wayne - Da Drought 3 Full Mixtape", artist="Lil Wayne") == "sequel"
    assert full("Dedication", "Lil Wayne - Dedication 2 mixtape", artist="Lil Wayne") == "sequel"
    assert full("Da Drought", "Lil Wayne Da Drought Trilogy", artist="Lil Wayne") == "sequel"
    assert full("Almighty DP", "Almighty DP full mixtape", channel="Someone Else") == "artist"
    for bad in ("Chief Keef Almighty DP reaction", "Chief Keef Almighty DP slowed", "Chief Keef Almighty DP 432hz",
                "Chief Keef Almighty DP instrumental", "Chief Keef Almighty DP nightcore"):
        assert full("Almighty DP", bad) == "bad-word", bad


def test_full_video_duration_window():
    assert full("Almighty DP", "Chief Keef Almighty DP", total=3000, duration=1700) == "duration"  # < 0.6x
    assert full("Almighty DP", "Chief Keef Almighty DP", total=3000, duration=1900) is None
    assert full("Almighty DP", "Chief Keef Almighty DP", total=3000, duration=4900) == "duration"  # > 1.6x
    assert full("Almighty DP", "Chief Keef Almighty DP", total=0, duration=1000) == "duration"  # < 20 min
    assert full("Almighty DP", "Chief Keef Almighty DP", total=0, duration=1300) is None


def test_pick_full_videos_closest_length_first():
    a, b = cand("Chief Keef Almighty DP", duration=2000), cand("Chief Keef Almighty DP full", duration=2900)
    assert um.pick_full_videos("Almighty DP", "Chief Keef", 3000, [a, b])[0] is b


def track(title, video, *, length=200.0, dur=200.0, artist="Drake", channel="Drake"):
    return um.track_reject(artist, title, length, cand(video, channel, dur))


def test_track_accepts_plain_match():
    assert track("Best I Ever Had", "Drake - Best I Ever Had (Official Audio)") is None
    assert track("Uptown (feat. Bun B)", "Drake - Uptown") is None


def test_track_spike_failure_cases():
    # generic title: must be the whole name and tight on length
    assert track("Skit", "Michael Blackson Skit") == "generic"
    assert track("Skit", "Drake - Skit", dur=200) is None
    assert track("Skit", "Drake - Skit", dur=240) == "duration"
    assert track("Intro", "Drake - Intro", dur=225) == "duration"  # 12.5% > 10%
    # instrumental / type beat
    assert track("10 Toes Down", "Drake - 10 Toes Down (Instrumental)") == "bad-word"
    assert track("Hot", "Hot Cheeto type beat") == "bad-word"
    # part naming: "Bang 2" is not "Bang Pt. 2"
    assert track("Bang 2", "Chief Keef - Bang Pt. 2", artist="Chief Keef", channel="Chief Keef") == "title"
    assert um.pick_track("Drake", "Bang", 0, []) is None


def test_track_duration_and_artist():
    assert track("Houstatlantavegas", "Drake - Houstatlantavegas", dur=215) is None  # +7.5%
    assert track("Houstatlantavegas", "Drake - Houstatlantavegas", dur=260) == "duration"
    assert track("Houstatlantavegas", "Houstatlantavegas", channel="Fan Page") == "artist"
    # unknown length on either side skips the window (non-generic)
    assert track("Houstatlantavegas", "Drake - Houstatlantavegas", length=0, dur=999) is None


def test_streaming_album():
    assert um.is_streaming_album("So Far Gone", "Drake", "So Far Gone (Deluxe)", "Drake")
    assert not um.is_streaming_album("So Far Gone", "Drake", "So Far Gone", "Someone Else")
    assert not um.is_streaming_album("So Far Gone", "Drake", "So Far Gone 2", "Drake")


def rg(title, date="2010-01-01", primary="Album", id_=None, statuses=("Official",)):
    return {"id": id_ or title, "title": title, "primary-type": primary, "first-release-date": date,
            "statuses": list(statuses)}


def test_official_title_filter():
    groups = [
        rg("So Far Gone", "2009-02-13"),
        rg("More Life (Deluxe Edition)", "2017"),
        rg("Comeback Season", "2007-09"),
        rg("Room for Improvement", "2006"),
        rg("Room For Improvement!", "2006"),  # not a dup: different norm
        rg("Some Single", "2012", primary="Single"),
        rg("Undated Tape", ""),
        rg("Comeback Season (Remastered)", "2008"),  # dup of earlier title after stripping
    ]
    kept = um.filter_release_groups(groups, ["So Far Gone", "More Life"])
    titles = [g["title"] for g in kept]
    assert "So Far Gone" not in titles and "More Life (Deluxe Edition)" not in titles
    assert "Some Single" not in titles
    assert titles.count("Comeback Season") + titles.count("Comeback Season (Remastered)") == 1
    assert titles[0] == "Comeback Season (Remastered)"  # newest first
    assert titles[-1] == "Undated Tape"


def test_pick_artist_ambiguity_rule():
    one = [{"id": "a", "name": "Drake", "score": 100}, {"id": "b", "name": "Drake Bell", "score": 70}]
    assert um.pick_artist("Drake", one) == "a"
    assert um.pick_artist("drake", [{"id": "a", "name": "DRAKE", "score": 90}]) == "a"
    assert um.pick_artist("Drake", [{"id": "a", "name": "Drake", "score": 89}]) is None  # score too low
    dup = one + [{"id": "c", "name": "Drake", "score": 95}]
    assert um.pick_artist("Drake", dup) is None  # ambiguous
    assert um.pick_artist("Drake", [{"id": "a", "name": "Drake Bell", "score": 100}]) is None


@pytest.fixture()
def mb_env(tmp_path, monkeypatch):
    engine = db._make_engine(f"sqlite:///{tmp_path / 'mb.db'}")
    SQLModel.metadata.create_all(engine)
    db.set_engine(engine)
    monkeypatch.setattr(mb, "GATE_SECONDS", 0)
    monkeypatch.setattr(mb, "BACKOFF_SECONDS", 0)


def _client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_find_artist_mocked_http_and_cache(mb_env):
    calls = []

    def handler(request):
        calls.append(request)
        assert request.headers["user-agent"] == "Bootleg/1.0 ( self-hosted )"
        if len(calls) == 1:
            return httpx.Response(503)  # retried
        return httpx.Response(200, json={"artists": [
            {"id": "mbid-1", "name": "Chief Keef", "score": 100}, {"id": "mbid-2", "name": "Chief Keef Jr", "score": 60}]})

    async def run():
        async with _client(handler) as c:
            first = await mb.find_artist(c, "Chief Keef")
            second = await mb.find_artist(c, "chief keef")
            return first, second

    assert asyncio.run(run()) == ("mbid-1", "mbid-1")
    assert len(calls) == 2  # 503 + retry; second lookup served from ExternalCache


def test_find_artist_ambiguous_and_down(mb_env):
    amb = {"artists": [{"id": "1", "name": "Bob", "score": 100}, {"id": "2", "name": "Bob", "score": 100}]}

    async def run(handler, name):
        async with _client(handler) as c:
            return await mb.find_artist(c, name)

    assert asyncio.run(run(lambda r: httpx.Response(200, json=amb), "Bob")) is None
    with pytest.raises(mb.MusicBrainzError):
        asyncio.run(run(lambda r: httpx.Response(503), "Down Artist"))
    assert mb.read_cache(f"mb:artist:v{mb.ARTIST_CACHE_VERSION}:downartist") is None  # failures are not cached


def test_image_allowlist_archive_only_as_redirect_hop():
    from app.stream import IMG_HOST_SUFFIXES, IMG_REDIRECT_ONLY_SUFFIXES, host_allowed

    assert host_allowed("https://coverartarchive.org/release-group/x/front-250")
    assert not host_allowed("https://archive.org/download/x/evil.svg")
    assert host_allowed("https://dn720004.ca.archive.org/x.jpg", IMG_HOST_SUFFIXES + IMG_REDIRECT_ONLY_SUFFIXES)
    assert not host_allowed("https://evil.example/x.jpg", IMG_HOST_SUFFIXES + IMG_REDIRECT_ONLY_SUFFIXES)
    assert not host_allowed("https://notarchive.org/x.jpg", IMG_HOST_SUFFIXES + IMG_REDIRECT_ONLY_SUFFIXES)
