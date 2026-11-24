"""Artist "Unreleased": junk, released re-uploads, duplicates, attribution pinning, endpoint caching."""
import asyncio
import time

import pytest

from app import attribution
from app import schemas as s
from app import unreleased
from app import youtube_service as yt
from app.attribution import Evidence
from app.routers import catalog

from conftest import track

COLE = "UC0ajkOzj8xE3Gs3LHCE243A"


@pytest.fixture(autouse=True)
def _fresh_state():
    for d in (unreleased._results, unreleased._running, unreleased._raw_cache, unreleased._released_mem,
              unreleased._released_jobs, unreleased._inflight):
        d.clear()
    catalog.unreleased_cache.clear()
    yield


def up(vid, title, views=None, duration=200, source="youtube", artist_id=COLE):
    return s.Track.model_validate(track(vid, title=title, artist="J. Cole", source=source, views=views,
                                        duration=duration, artistId=artist_id))


def ids(tracks):
    return [t.video_id for t in tracks]


def pick(tracks, released=(), evidence=None):
    return unreleased.select(tracks, COLE, "J. Cole", {unreleased.song_key(t, "J. Cole") for t in released},
                             set(), evidence)


# ---------------------------------------------------------------- junk

@pytest.mark.parametrize("title", [
    "Nothing Lasts Forever LYRICS ON SCREEN", "Can I Holla At You (Lyrics sync with music)",
    "Work Out (Karaoke Version)", "Work Out (Lyric Video)", "Work Out (Slowed + Reverb)", "Work Out (Sped Up)",
    "Work Out - Nightcore", "Work Out (8D Audio)", "Work Out (Bass Boosted)", "Work Out 1 Hour Loop",
    "Work Out (Clean Version)", "Work Out (Instrumental)", "[FREE] J. Cole Type Beat - Work Out",
    "Work Out (Cover)", "Work Out (DJ Mustard Remix)", "Work Out (Extended)", "Work Out AI Cover",
    "Reacting to Work Out", "Work Out (with lyrics)", "Of Dreams Before The Fall (Full EP)", "What You Sayin (432hz)", "Huntin (432 Hertz)",
])
def test_junk_versions_dropped(title):
    assert unreleased.is_junk(title, "J. Cole")
    assert pick([up("a", title)]) == []


@pytest.mark.parametrize("title", [
    "Poor Thang (Unreleased Remix)", "Work Out (J. Cole Remix)", "Lost Ones (Cole World Leak) [EXCLUSIVE + HD]",
    "Javari (Unreleased)", "Work Out (OG Version)",
])
def test_real_uploads_not_junk(title):
    assert not unreleased.is_junk(title, "J. Cole")


@pytest.mark.parametrize("title", ["How To Love (Demo)", "24 Hours", "Cover Girl", "Loop", "Instrumental Freestyle"])
def test_song_names_that_look_like_junk_words_are_kept(title):
    assert not unreleased.is_junk(title, "J. Cole")


def test_sequel_is_not_the_released_original():
    assert ids(pick([up("a", "Hustler Musik 2")], ["Hustler Musik"])) == ["a"]


def test_title_that_is_just_the_artist_is_dropped():
    assert pick([up("a", "J. Cole")]) == []


# ---------------------------------------------------------------- released songs

def test_released_reupload_dropped_alternate_take_kept():
    released = ["No Role Modelz", "Work Out", "Kenny Lofton (feat. Young Jeezy)"]
    tracks = [
        up("a", "No Role Modelz", 10**7),
        up("b", "Work Out (Official Audio)", 10**6),
        up("c", "Work Out [Leak]", 10**5),  # a leak marker alone does not make it a different song
        up("d", "Kenny Lofton ft. Young Jeezy", 10**5),
        up("e", "No Role Modelz (OG Version)", 900),
        up("f", "Work Out (Demo)", 800),
        up("g", "Work Out (early version)", 700, duration=260),  # another take than the demo
        up("h", "Javari (Unreleased)", 600),
        up("i", "No Role Models", 500),  # small spelling difference is still the released song
    ]
    assert ids(pick(tracks, released)) == ["e", "f", "g", "h"]


def test_released_match_reads_dash_suffix():
    assert ids(pick([up("a", "Work Out - Cole World Sessions")], ["Work Out"])) == []


# ---------------------------------------------------------------- duplicates

def test_cross_source_duplicate_collapses_to_best_copy():
    tracks = [
        up("yt1", "Javari (Unreleased)", 50_000, duration=201),
        up("sc:1", "Javari", 900, duration=200, source="soundcloud"),
        up("yt2", "JAVARI *UNRELEASED)", 70_000, duration=199),
    ]
    ev = {"sc:1": Evidence(channel="J. Cole", artist_channel=True)}
    assert ids(pick(tracks, evidence=ev)) == ["sc:1"]  # verified SoundCloud uploader wins
    assert ids(pick(tracks)) == ["yt2"]  # otherwise the most viewed


def test_full_song_beats_snippet_and_different_lengths_stay_apart():
    tracks = [
        up("snip", "Javari (Snippet)", 10**6, duration=30),
        up("full", "Javari (Unreleased)", 1000, duration=200),
        up("long", "Javari", 500, duration=320),  # a different, longer version
        up("intro", "Javari (Unreleased) [HQ]", 400, duration=215),  # same song, a longer intro
    ]
    assert sorted(ids(pick(tracks))) == ["full", "long"]


def test_visualizer_ranks_below_audio():
    tracks = [up("v", "Javari (Visualizer)", 10**6), up("a", "Javari (Unreleased)", 10)]
    assert ids(pick(tracks)) == ["a"]


def test_other_artists_and_official_tracks_excluded():
    tracks = [up("a", "Javari"), up("b", "Song", artist_id="UCdrake"),
              s.Track.model_validate(track("c", title="Official", artist="J. Cole", artistId=COLE))]
    assert ids(pick(tracks)) == ["a"]


# ---------------------------------------------------------------- attribution pinning

def test_prefer_known_pins_the_page_artist(client):
    t = up("a", "Javari #unreleasedvault", artist_id=None)
    known = {attribution.norm("J. Cole"): ("J. Cole", COLE)}
    ev = {"a": Evidence(description="Artist: Cole Fan Vault\nArtist: J. Cole")}
    plain = asyncio.run(attribution.attribute([t], ev, known=known))
    pinned = asyncio.run(attribution.attribute([t], ev, known=known, prefer_known=True))
    assert plain[0].artist_id is None  # "Cole Fan Vault" is not looked up yet
    assert pinned[0].artist_id == COLE


# ---------------------------------------------------------------- endpoint

def _ttl(key):
    return catalog.unreleased_cache._items[key][0] - time.monotonic()


def test_endpoint_caches_degraded_results_briefly(login, client, monkeypatch):
    login()
    calls = []

    async def fake(browse_id):
        calls.append(browse_id)
        return ([up("a", "Javari")], browse_id == "UCslow")

    monkeypatch.setattr(unreleased, "artist_unreleased", fake)
    assert client.get("/api/artist/UCslow/unreleased").json()["degraded"] is True
    assert client.get("/api/artist/UCfine/unreleased").json()["degraded"] is False
    assert _ttl("UCslow") <= catalog.UNRELEASED_DEGRADED_TTL < 5 < _ttl("UCfine")  # the refetch at ~5 s recomputes
    client.get("/api/artist/UCfine/unreleased")
    assert calls == ["UCslow", "UCfine"]


def test_endpoint_caches_empty_results_briefly(login, client, monkeypatch):
    login()

    async def empty(_browse_id):
        return [], False

    monkeypatch.setattr(unreleased, "artist_unreleased", empty)
    assert client.get("/api/artist/UCx/unreleased").json() == {"tracks": [], "degraded": False}
    assert _ttl("UCx") <= catalog.DEGRADED_TTL


class SlowYTM:
    """Artist page plus a released-songs playlist; the yt-dlp search never finishes in time."""

    def get_artist(self, browse_id):
        return {"name": "J. Cole", "songs": {"browseId": "VLsongs", "results": []}}

    def get_playlist(self, pid, limit=100):
        return {"tracks": [{"title": "No Role Modelz"}]}

    def search(self, query, filter=None, limit=20):
        return [
            {"title": "J. Cole - No Role Modelz", "videoId": "reup0000001", "views": "9M",
             "videoType": "MUSIC_VIDEO_TYPE_UGC", "artists": [{"name": "Fan", "id": "UCf"}], "duration": "3:00"},
            {"title": "J. Cole - Javari (Unreleased)", "videoId": "fan00000001", "views": "1M",
             "videoType": "MUSIC_VIDEO_TYPE_UGC", "artists": [{"name": "Vault", "id": "UCv"}], "duration": "3:20"},
        ]


def test_late_search_is_kept_for_the_refetch(login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: SlowYTM())
    monkeypatch.setattr(unreleased, "SEARCH_SECONDS", 0.3)
    monkeypatch.setattr(unreleased, "MAX_SEARCH_FAILURES", 1)  # SoundCloud is down in tests: no retries left
    gate = {"open": False}

    def slow_ytdlp(query, count=20):
        while not gate["open"]:
            time.sleep(0.02)
        return [{"id": "late0000001", "title": "J. Cole - Late Song (Unreleased)", "channel": "Vault",
                 "duration": 180, "view_count": 5}]

    monkeypatch.setattr(yt, "_ytdlp_search_blocking", slow_ytdlp)
    first = client.get(f"/api/artist/{COLE}/unreleased").json()
    assert first["degraded"] is True
    assert [t["videoId"] for t in first["tracks"]] == ["fan00000001"]  # the re-upload of a released song is gone
    gate["open"] = True
    deadline = time.monotonic() + 3
    while any(k.startswith("ytdlp|") for k in unreleased._running) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert _ttl(COLE) <= catalog.UNRELEASED_DEGRADED_TTL
    catalog.unreleased_cache.clear()  # the client's refetch at ~5 s comes after that TTL
    second = client.get(f"/api/artist/{COLE}/unreleased").json()
    assert second["degraded"] is False
    assert [t["videoId"] for t in second["tracks"]] == ["fan00000001", "late0000001"]
