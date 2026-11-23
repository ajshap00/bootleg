"""Artist attribution for fan uploads: candidates, confirmation, cache, stats, Unreleased ranking."""
import asyncio
import time

import pytest

from app import attribution
from app import schemas as s
from app import youtube_service as yt
from app import unreleased
from app.attribution import candidates
from app.external_cache import write_cache
from app.routers.history import top_artists

from conftest import track

WAYNE = "UC4IAZ3dowcXyvVYBx4hucSQ"


# ---------------------------------------------------------------- candidates (pure)

@pytest.mark.parametrize(
    "title, expected_first",
    [
        ("Lil Wayne - Hollyweezy (Unreleased)", "Lil Wayne"),
        ("Lil Wayne ft. Drake - Something [Leak]", "Lil Wayne"),
        ("Lil Wayne Unreleased Song 2009 (prod. X)", "Lil Wayne"),
        ("Lil Wayne's unreleased song - Dedication 3", "Lil Wayne's unreleased song"),
        ("Last One Standing by Lil Wayne x Cardi B (Unreleased Track)", "Lil Wayne"),
        ("[LEAK] Lil Wayne - Hard Body", "Lil Wayne"),
    ],
)
def test_title_candidates(title, expected_first):
    assert candidates(title)[0] == expected_first


def test_possessive_leading_name_is_a_later_candidate():
    assert "Lil Wayne" in candidates("Lil Wayne's unreleased song - Dedication 3")


def test_type_beats_and_reactions_never_attribute():
    assert candidates("[FREE] Lil Wayne Type Beat - X") == []
    assert candidates("Lil Wayne - Hollyweezy REACTION") == []


def test_prod_by_is_not_the_artist():
    assert "Some Producer" not in candidates("Hollyweezy (prod. by Some Producer)")


def test_hashtag_and_description_candidates():
    assert candidates("Crazy song #lilwayne #unreleased") == ["lilwayne"]
    assert candidates("Hollyweezy", description="Artist: Lil Wayne\nProducer: X") == ["Lil Wayne"]


def test_alias_is_allowed_to_miss():
    assert "Lil Wayne" not in candidates("Weezy F Baby - Hollyweezy")


def test_channel_only_when_artist_channel():
    assert candidates("Hollyweezy", channel="WeezyVault") == []
    assert candidates("Hollyweezy", channel="Lil Wayne - Topic") == ["Lil Wayne"]
    assert candidates("Hollyweezy", channel="LilWayneVEVO") == ["Lil Wayne"]
    assert candidates("Hollyweezy", channel="Lil Wayne", artist_channel=True) == ["Lil Wayne"]


# ---------------------------------------------------------------- confirmation

def yt_track(vid: str, title: str, artist: str = "Fan", views: int | None = None, **extra) -> s.Track:
    return s.Track.model_validate(track(vid, title=title, artist=artist, source="youtube", views=views, **extra))


@pytest.fixture()
def artists(client, monkeypatch):
    """Fake YT Music artist search; records queries. `client` gives a fresh DB for the cache."""
    calls: list[str] = []
    catalog = {
        "lil wayne": [s.ArtistSummary(browse_id="UCfan", name="Lil Wayne Fan Club"),
                      s.ArtistSummary(browse_id=WAYNE, name="Lil Wayne")],
        "lilwayne": [s.ArtistSummary(browse_id=WAYNE, name="Lil Wayne")],
        "drake": [s.ArtistSummary(browse_id="UCdrake", name="Drake")],
    }

    async def search(name):
        calls.append(name)
        return catalog.get(name.lower(), [s.ArtistSummary(browse_id="UCother", name=name + " Fan Club")])

    monkeypatch.setattr(attribution, "_search_artists", search)
    return calls


def run(coro):
    return asyncio.run(coro)


async def _drain():
    while attribution._inflight:
        await asyncio.gather(*list(attribution._inflight.values()), return_exceptions=True)


def settled(tracks, **kw):
    """Attribute, let the background lookups finish, attribute again (what a second request sees)."""
    async def go():
        first = await attribution.attribute(tracks, **kw)
        await _drain()
        return first, await attribution.attribute(tracks, **kw)

    return run(go())


def test_first_pass_is_cache_only_and_second_is_confirmed(artists):
    first, second = settled([yt_track("v1", "Lil Wayne ft. Drake - Something [Leak]")])
    assert first[0].artist_id is None and artists == ["Lil Wayne"]
    assert (second[0].artist, second[0].artist_id) == ("Lil Wayne", WAYNE)


def test_hashtag_confirms_through_normalized_name(artists):
    assert settled([yt_track("v1", "crazy one #lilwayne")])[1][0].artist_id == WAYNE


def test_near_name_is_rejected(artists):
    out = settled([yt_track("v1", "Lil Wayne Fan - Hollyweezy")])[1]
    assert out[0].artist_id is None and out[0].artist == "Fan"


def test_official_tracks_untouched(artists):
    t = s.Track.model_validate(track("v1", title="Lil Wayne - X", artist="Someone"))
    assert settled([t])[1][0] == t
    assert artists == []


def test_lookups_cached_including_misses(artists):
    tracks = [yt_track("v1", "Lil Wayne - A"), yt_track("v2", "Nobody Known - B")]
    settled(tracks)
    first = list(artists)
    settled(tracks)
    assert sorted(first) == ["Lil Wayne", "Nobody Known"] and artists == first


def test_later_candidate_looked_up_only_after_a_miss(artists):
    tracks = [yt_track("v1", "Nobody Known - B #lilwayne")]

    async def go():
        await attribution.attribute(tracks)
        await _drain()
        assert artists == ["Nobody Known"]
        await attribution.attribute(tracks)
        await _drain()
        return await attribution.attribute(tracks)

    assert run(go())[0].artist_id == WAYNE and artists == ["Nobody Known", "lilwayne"]


def test_known_seed_needs_no_lookup_and_first_candidate_wins(artists):
    known = {"lilwayne": ("Lil Wayne", WAYNE)}
    tracks = [yt_track("v1", "Lil Wayne - A"), yt_track("v2", "Drake - GANG GANG (with Lil Wayne)")]
    first, second = settled(tracks, known=known)
    assert [t.artist_id for t in first] == [WAYNE, None]  # Drake not cached yet: not handed to Wayne
    assert [t.artist_id for t in second] == [WAYNE, "UCdrake"]
    assert artists == ["Drake"]


def test_failed_lookup_is_not_cached(artists, monkeypatch):
    async def boom(_name):
        raise yt.ExtractionError("YT Music artist search failed")

    monkeypatch.setattr(attribution, "_search_artists", boom)
    t = yt_track("v1", "Drake - X #lilwayne")
    assert settled([t])[1][0].artist_id is None
    calls = []

    async def ok(name):
        calls.append(name)
        return [s.ArtistSummary(browse_id="UCdrake", name="Drake")]

    monkeypatch.setattr(attribution, "_search_artists", ok)
    assert settled([t])[1][0].artist_id == "UCdrake"
    assert calls == ["Drake"]


def _hang(monkeypatch):
    async def hang(_name):
        await asyncio.sleep(3600)

    monkeypatch.setattr(attribution, "_search_artists", hang)


def test_search_never_waits_on_artist_lookups(monkeypatch):
    _hang(monkeypatch)
    vid = {"title": "Lil Wayne - Hollyweezy (Unreleased)", "videoId": "fan00000001", "resultType": "video",
           "videoType": "MUSIC_VIDEO_TYPE_UGC", "artists": [{"name": "Fan", "id": "UCfan"}], "duration": "3:00"}
    monkeypatch.setattr(yt, "_ytm_search_blocking", lambda q, f: [vid] if f == "videos" else [])
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda q, n=20: [])

    async def go():
        res = await asyncio.wait_for(yt.search("lil wayne unreleased"), 2)
        for task in list(attribution._inflight.values()):
            task.cancel()
        return res

    assert [t.video_id for t in run(go()).youtube] == ["fan00000001"]


def test_recording_does_not_wait_on_lookups(login, client, monkeypatch):
    login()
    _hang(monkeypatch)
    fan = track("f1111111111", title="Hollyweezy", artist="Fan", source="youtube",
                originalTitle="Lil Wayne - Hollyweezy (Unreleased)")
    started = time.monotonic()
    assert client.post("/api/history", json={"track": fan}).status_code == 200
    assert time.monotonic() - started < 2


def test_history_attributes_fan_upload_and_stats_credit_artist(login, client, artists):
    login()
    write_cache("attr:artist:lilwayne", {"v": {"name": "Lil Wayne", "id": WAYNE}})
    # A YT Music fan upload carries its uploader's id; attribution still replaces it.
    fan = track("f1111111111", title="Hollyweezy (Unreleased)", artist="Fan Channel", source="youtube",
                originalTitle="Lil Wayne - Hollyweezy (Unreleased)", artistId="UCuploader")
    old = track("o1111111111", title="Old", artist="Lil Wayne ft. Drake")  # pre-attribution row, no id
    for body in (fan, fan, old):
        assert client.post("/api/history", json={"track": body}).status_code == 200
    recorded = next(h["track"] for h in client.get("/api/history").json() if h["track"]["id"] == "f1111111111")
    assert (recorded["artist"], recorded["artistId"]) == ("Lil Wayne", WAYNE)
    top = client.get("/api/stats").json()["topArtists"]
    assert len(top) == 1 and top[0]["artist"] == "Lil Wayne" and top[0]["artistId"] == WAYNE and top[0]["plays"] == 3


# ---------------------------------------------------------------- stats grouping (pure)

def T(vid, artist, artist_id=None):
    return s.Track.model_validate(track(vid, artist=artist, artistId=artist_id))


def test_stats_group_by_id_then_primary_name():
    rows = [T("a", "Lil Wayne ft. Drake"), T("b", "Lil Wayne"), T("c", "Lil Wayne, Drake", WAYNE),
            T("d", "Drake & Future"), T("e", "Drake")]
    got = [(a.artist, a.artist_id, a.plays) for a in top_artists(rows)]
    assert got == [("Lil Wayne", WAYNE, 3), ("Drake", None, 2)]


def test_stats_fold_old_uploader_id_rows_into_artist():
    rows = [T("a", "Lil Wayne", WAYNE), T("b", "Lil Wayne", WAYNE), T("c", "Lil Wayne", "UCfanchannel")]
    assert [(a.artist, a.artist_id, a.plays) for a in top_artists(rows)] == [("Lil Wayne", WAYNE, 3)]


def test_stats_name_only_groups_without_ids():
    got = [(a.artist, a.plays) for a in top_artists([T("a", "Lil Wayne ft. Drake"), T("b", "Lil Wayne")])]
    assert got == [("Lil Wayne", 2)]


# ---------------------------------------------------------------- unreleased ranking (pure)

def test_rank_unreleased_filters_dedupes_and_sorts():
    tracks = [
        yt_track("a", "Hollyweezy (Unreleased)", "Lil Wayne", 500, artistId=WAYNE),
        yt_track("b", "Hollyweezy [CDQ]", "Lil Wayne", 9000, artistId=WAYNE),
        yt_track("c", "Big Song", "Lil Wayne", 100, artistId=WAYNE),
        yt_track("d", "Top Song Reupload", "Lil Wayne", 10**7, artistId=WAYNE),
        yt_track("e", "Other Guy Song", "Drake", 10**6, artistId="UCdrake"),
        yt_track("f", "Unattributed", "Fan", 10**6),
        yt_track("g", "No Views", "Lil Wayne", None, artistId=WAYNE),
        s.Track.model_validate(track("h", title="Official", artist="Lil Wayne", artistId=WAYNE, views=10**8)),
    ]
    out = unreleased.select(tracks, WAYNE, "Lil Wayne", released=set(), exclude_ids={"d"})
    assert [t.video_id for t in out] == ["b", "c", "g"]


def test_parse_views():
    assert [yt.parse_views(v) for v in ("4.1M", "12K", "214", "1.2B", "1,234 views", "No views", None, 77)] == [
        4_100_000, 12_000, 214, 1_200_000_000, 1234, None, None, 77]


# ---------------------------------------------------------------- artist page wiring

class FakeArtistYTM:
    def get_artist(self, browse_id):
        return {"name": "Lil Wayne", "songs": {"results": [
            {"title": "Lollipop", "videoId": "top00000001", "videoType": "MUSIC_VIDEO_TYPE_ATV",
             "artists": [{"name": "Lil Wayne", "id": WAYNE}]}]}}

    def search(self, query, filter=None, limit=20):
        assert filter == "videos"
        return [
            {"title": "Lil Wayne - Hollyweezy (Unreleased)", "videoId": "fan00000001", "views": "1.2M",
             "videoType": "MUSIC_VIDEO_TYPE_UGC", "artists": [{"name": "WeezyVault", "id": "UCvault"}], "duration": "3:00"},
            {"title": "Lil Wayne - Lollipop (fan upload)", "videoId": "top00000001", "views": "9M",
             "videoType": "MUSIC_VIDEO_TYPE_UGC", "artists": [{"name": "X", "id": "UCx"}], "duration": "3:00"},
            {"title": "[FREE] Lil Wayne Type Beat - Wave", "videoId": "beat0000001", "views": "5M",
             "videoType": "MUSIC_VIDEO_TYPE_UGC", "artists": [{"name": "Beats", "id": "UCb"}], "duration": "3:00"},
        ]


def test_artist_unreleased_survives_ytdlp_403(login, client, monkeypatch):
    login()
    monkeypatch.setattr(yt, "_ytmusic", lambda: FakeArtistYTM())

    def forbidden(*_a, **_k):
        raise RuntimeError("HTTP Error 403: Forbidden")

    monkeypatch.setattr(yt, "_ytdlp_search_blocking", forbidden)
    body = client.get(f"/api/artist/{WAYNE}/unreleased").json()
    assert [(t["videoId"], t["artistId"], t["views"]) for t in body["tracks"]] == [
        ("fan00000001", WAYNE, 1_200_000)]
    assert body["degraded"] is True  # yt-dlp failed: retried soon
    page = client.get(f"/api/artist/{WAYNE}").json()
    assert page["fromYoutube"] == [] and page["unreleased"] == []
