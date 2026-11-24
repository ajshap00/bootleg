"""Age-restricted videos: detection on both resolve paths and the stand-in upload (all network mocked)."""
import asyncio

import httpx
import pytest
from sqlmodel import Session

from app import db, schemas as s, stand_in, stream, youtube_service as ys
from app import spotify_match as sm
from app.external_cache import read_cache, write_cache
from app.tracks_repo import upsert_track
from app.youtube_service import AgeRestrictedError, ExtractionError, StreamInfo
from test_direct_resolve import YouTube, yt  # noqa: F401 - yt is a fixture
from test_stream import BLOB, SIZE, Upstream

ORIG = "4fGyXDiGvXQ"
SUB = "subst123456"
ROW = sm.CsvRow("Rusty (feat. Earl Sweatshirt)", "Tyler, The Creator", "Wolf", 310.0)


def cand(video_id: str, title: str, artist: str = "Tyler, The Creator", duration: float = 311.0,
         source: str = "ytmusic", original_title: str | None = None, **kw) -> s.Track:
    return s.Track(id=video_id, video_id=video_id, source=source, title=title, original_title=original_title or title,
                   artist=artist, duration=duration, **kw)


# ---------------------------------------------------------------- detection

class AgeGated(YouTube):
    async def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/sw.js_data":
            return await super().__call__(request)
        self.players.append(request)
        return httpx.Response(200, json={
            "playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": "Sign in to confirm your age", "desktopLegacyAgeGateReason": 1},
            "videoDetails": {"title": "Rusty", "author": "Tyler, The Creator - Topic", "lengthSeconds": "310"},
        })


def test_direct_age_gate_is_final_and_carries_details(yt):  # noqa: F811
    yt["yt"] = AgeGated()
    with pytest.raises(AgeRestrictedError) as err:
        asyncio.run(ys.resolve_stream(ORIG))
    assert yt["ydl"] == []  # no yt-dlp client is tried after an age gate
    assert (err.value.title, err.value.author, err.value.duration) == ("Rusty", "Tyler, The Creator - Topic", 310.0)


@pytest.mark.parametrize("status", ["AGE_CHECK_REQUIRED", "AGE_VERIFICATION_REQUIRED"])
def test_age_statuses_detected(yt, status):  # noqa: F811
    yt["yt"] = YouTube(status=status)
    with pytest.raises(AgeRestrictedError):
        asyncio.run(ys.resolve_stream(ORIG))


def test_bot_check_login_required_is_not_an_age_gate(yt):  # noqa: F811
    yt["yt"] = YouTube(status="LOGIN_REQUIRED")  # reason "nope": the bot check
    assert "ydl=1" in asyncio.run(ys.resolve_stream(ORIG)).url


def test_ytdlp_age_message_detected(yt, monkeypatch):  # noqa: F811
    yt["yt"] = YouTube(status="UNPLAYABLE")
    calls = []

    def extract(video_id, extractor_args):
        calls.append(extractor_args["youtube"].get("player_client"))
        raise RuntimeError(f"ERROR: [youtube] {video_id}: Sign in to confirm your age. This video may be inappropriate")

    monkeypatch.setattr(ys, "_extract_stream", extract)
    with pytest.raises(AgeRestrictedError):
        asyncio.run(ys.resolve_stream(ORIG))
    assert calls == [["visionos"]]  # the default-clients fallback is skipped too


# ---------------------------------------------------------------- matching

@pytest.mark.parametrize("track", [
    cand("a", "Rusty (feat. Earl Sweatshirt)"),
    cand("b", "Rusty", artist="Tyler, The Creator", source="youtube", original_title="Tyler, The Creator - Rusty (Official Audio)", duration=305),
    cand("c", "Rusty (feat. Earl Sweatshirt & Domo Genesis)", source="soundcloud", duration=316.9),
])
def test_same_recording_accepted(track):
    assert stand_in.accept(ROW, track) is None


@pytest.mark.parametrize("title,reason", [
    ("Rusty (Live)", "version"),
    ("Rusty (Remix)", "version"),
    ("Rusty (Sped Up)", "version"),
    ("Rusty (Slowed + Reverb)", "version"),
    ("Rusty (Karaoke Version)", "version"),
    ("Rusty (Cover)", "version"),
    ("Rusty (Instrumental)", "version"),
    ("Rusty Type Beat", "title"),
    ("Rustic", "title"),
])
def test_version_mismatch_and_other_songs_rejected(title, reason):
    assert stand_in.accept(ROW, cand("x", title)) == reason


def test_wrong_artist_or_duration_rejected():
    assert stand_in.accept(ROW, cand("x", "Rusty", artist="Somebody Else")) == "artist"
    assert stand_in.accept(ROW, cand("x", "Rusty", duration=318.0)) == "duration"
    assert stand_in.accept(ROW, cand("x", "Rusty", duration=0)) == "duration"


# ---------------------------------------------------------------- endpoints

@pytest.fixture()
def gated(login, client, monkeypatch):
    """ORIG is age-gated; every other YouTube id resolves. Searches answer from `h.results`."""
    login()
    up = Upstream()
    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(up))
    for table in (stream._totals, stream._heads, stream._head_tasks, stand_in._known):
        table.clear()
    stream.url_cache._items.clear()
    h = type("H", (), {})()
    h.resolves, h.searches, h.results = [], [], {"YT Music": [], "YouTube": [], "YT Music videos": [], "SoundCloud": []}

    async def fake_resolve(video_id):
        h.resolves.append(video_id)
        if video_id == ORIG:
            raise AgeRestrictedError("LOGIN_REQUIRED: Sign in to confirm your age", "Rusty", "Tyler, The Creator - Topic", 310.0)
        if video_id.startswith("dead"):
            raise ExtractionError("Stream resolve failed", "Video unavailable")
        return StreamInfo(url=f"https://rr1.googlevideo.com/videoplayback?v={video_id}&expire=9999999999",
                          expires_at=9999999999.0, loudness_db=-2.5)

    def source(name):
        async def search(query):
            h.searches.append((name, query))
            return [(t, f"{t.artist} uploads") for t in h.results[name]]
        return search

    monkeypatch.setattr(ys, "resolve_stream", fake_resolve)
    monkeypatch.setattr(stand_in, "SOURCES", tuple((n, source(n)) for n in h.results))
    with Session(db.get_engine()) as session:
        upsert_track(session, s.Track.model_validate({
            "id": ORIG, "videoId": ORIG, "source": "ytmusic", "title": "Rusty (feat. Earl Sweatshirt)",
            "originalTitle": "Rusty (feat. Earl Sweatshirt)", "artist": "Tyler, The Creator", "album": "Wolf",
            "duration": 310, "explicit": True,
        }))
        session.commit()
    h.up = up
    return h


def test_age_error_then_stand_in_found(client, gated):
    gated.results["YT Music"] = [
        cand(ORIG, "Rusty (feat. Earl Sweatshirt)", duration=310),  # the gated original itself
        cand("live1234567", "Rusty (Live at Camp Flog Gnaw)"),
        cand("dead1234567", "Rusty (feat. Earl Sweatshirt)", explicit=True),  # acceptable but gone
        cand("clean123456", "Rusty (feat. Earl Sweatshirt)"),
        cand(SUB, "Rusty (feat. Earl Sweatshirt)", explicit=True),
    ]
    r = client.post(f"/api/stream/{ORIG}/prepare")
    assert r.status_code == 200 and r.json() == {"ok": True, "loudnessDb": -2.5}
    assert gated.searches == [("YT Music", "tyler the creator rusty")]
    assert gated.resolves == [ORIG, "dead1234567", SUB]  # explicit edits first; the first that resolves wins
    r = client.get(f"/api/stream/{ORIG}", headers={"Range": "bytes=0-"})
    assert r.status_code == 206 and r.content == BLOB and r.headers["content-type"] == "audio/mp4"
    assert r.headers["content-range"] == f"bytes 0-{SIZE - 1}/{SIZE}"
    assert all(f"v={SUB}" in url for url, _ in gated.up.calls)
    assert stream._heads.get(SUB) is not None or any(f"v={SUB}" in u for u in stream._totals)  # head cache / totals keyed on the stand-in
    assert gated.resolves == [ORIG, "dead1234567", SUB]  # later requests resolve nothing
    stored = read_cache("stand-in:" + ORIG, stand_in.HIT_TTL)
    assert stored["id"] == SUB and stored["source"] == "YT Music" and stored["uploader"] == "Tyler, The Creator uploads"


def test_falls_through_to_soundcloud(client, gated, monkeypatch):
    sc_id = "sc:123456"
    gated.results["SoundCloud"] = [cand(sc_id, "Rusty", source="soundcloud", duration=313)]

    async def not_hls(track_id):
        return False

    async def progressive(track_id):
        return StreamInfo(url="https://cf-media.sndcdn.com/x.mp3?Policy=p", expires_at=9999999999.0, content_type="audio/mpeg")

    monkeypatch.setattr(stream.sc_stream, "is_hls", not_hls)
    monkeypatch.setattr(stream.sc_stream, "progressive_info", progressive)
    r = client.get(f"/api/stream/{ORIG}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.headers["content-type"] == "audio/mpeg" and r.content == BLOB[:2]
    assert [n for n, _ in gated.searches] == ["YT Music", "YouTube", "YT Music videos", "SoundCloud"]


def test_no_acceptable_candidate_keeps_clean_error_and_remembers_miss(client, gated):
    gated.results["YT Music"] = [cand("remix123456", "Rusty (Remix)"), cand("other123456", "Rusty", artist="Rusty Tribute Band")]
    gated.results["YouTube"] = [cand("sped1234567", "Rusty", original_title="Tyler, The Creator - Rusty (sped up)", source="youtube")]
    r = client.get(f"/api/stream/{ORIG}", headers={"Range": "bytes=0-"})
    assert r.status_code == 502 and "Age-restricted" in r.json()["message"]
    assert len(gated.searches) == 4 and gated.up.calls == []
    assert read_cache("stand-in-miss:" + ORIG, stand_in.MISS_TTL) is True
    # Negative cache in memory: no resolve and no search on the next play.
    r = client.post(f"/api/stream/{ORIG}/prepare")
    assert r.status_code == 502 and len(gated.searches) == 4 and gated.resolves == [ORIG]


def test_query_is_normalized():
    row = sm.CsvRow("FUCKING YOUNG / PERFECT (feat. Charlie Wilson & Kali Uchis)", "Tyler, The Creator", None, 402.0)
    seen = []

    async def search(query):
        seen.append(query)
        return []

    async def resolve(_):
        return None

    import app.stand_in as si
    orig = si.SOURCES
    si.SOURCES = (("S", search),)
    try:
        asyncio.run(si._search(ORIG, row, True, resolve))
    finally:
        si.SOURCES = orig
    assert seen == ["tyler the creator fucking young perfect"]


def test_negative_cache_in_db_honored_after_restart(client, gated):
    write_cache("stand-in-miss:" + ORIG, True)
    assert client.post(f"/api/stream/{ORIG}/prepare").status_code == 502
    assert gated.searches == []


def test_empty_youtube_search_is_not_cached_as_a_miss(client, gated, monkeypatch):
    async def empty(query):
        return []

    monkeypatch.setattr(stand_in.youtube_service, "search_songs", empty)
    monkeypatch.setattr(stand_in, "SOURCES", (("YT Music", stand_in._songs),))
    assert client.post(f"/api/stream/{ORIG}/prepare").status_code == 502
    assert read_cache("stand-in-miss:" + ORIG, stand_in.MISS_TTL) is None
    assert stand_in.remembered(ORIG) == (True, None)  # retried after RETRY_SECONDS, not a day


def test_search_error_is_not_cached_as_a_miss(client, gated, monkeypatch):
    async def broken(query):
        raise ExtractionError("YT Music song search failed", "HTTP 429")

    monkeypatch.setattr(stand_in, "SOURCES", (("YT Music", broken),))
    assert client.post(f"/api/stream/{ORIG}/prepare").status_code == 502
    assert read_cache("stand-in-miss:" + ORIG, stand_in.MISS_TTL) is None


def test_cached_mapping_used_without_search(client, gated):
    write_cache("stand-in:" + ORIG, {"id": SUB, "title": "Rusty", "uploader": "Tyler, The Creator - Topic", "duration": 310, "source": "YT Music"})
    r = client.post(f"/api/stream/{ORIG}/prepare")
    assert r.status_code == 200 and gated.searches == [] and gated.resolves == [ORIG, SUB]
    r = client.get(f"/api/stream/{ORIG}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == BLOB[:2]
    assert gated.resolves == [ORIG, SUB]


def test_dead_cached_stand_in_is_replaced(client, gated):
    stand_in._known[ORIG] = ({"id": "dead1234567"}, 9e12)
    write_cache("stand-in:" + ORIG, {"id": "dead1234567"})
    gated.results["YT Music"] = [cand(SUB, "Rusty (feat. Earl Sweatshirt)")]
    assert client.post(f"/api/stream/{ORIG}/prepare").status_code == 200
    assert read_cache("stand-in:" + ORIG, stand_in.HIT_TTL)["id"] == SUB


def test_ordinary_tracks_never_search(client, gated):
    assert client.post("/api/stream/abc12345678/prepare").status_code == 200
    assert gated.searches == [] and gated.resolves == ["abc12345678"]
