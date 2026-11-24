"""The direct innertube visionos resolve and its fallbacks to yt-dlp (all network mocked)."""
import asyncio
import json

import httpx
import pytest

from app import youtube_service as ys
from app.youtube_service import fetch_loudness as real_fetch_loudness  # conftest stubs the module attribute

VID = "abc12345678"
UA = ys._VISIONOS_FALLBACK["context"]["client"]["userAgent"]


def gv(itag: int, extra: str = "") -> str:
    return f"https://rr1.googlevideo.com/videoplayback?expire=1900000000&itag={itag}{extra}"


def fmt(itag: int, mime: str = 'audio/mp4; codecs="mp4a.40.2"', quality: str = "AUDIO_QUALITY_MEDIUM", **kw) -> dict:
    return {"itag": itag, "mimeType": mime, "audioQuality": quality, "bitrate": 130000, "url": gv(itag), **kw}


STANDARD = [
    fmt(18, 'video/mp4; codecs="avc1"'),
    fmt(139, quality="AUDIO_QUALITY_LOW", bitrate=49000),
    fmt(140),
    fmt(251, 'audio/webm; codecs="opus"', bitrate=160000),
]


class YouTube:
    """Mock www.youtube.com: sw.js_data plus /youtubei/v1/player."""

    def __init__(self, formats=STANDARD, status="OK", http_status=200, hang: int = 0, audio_config=None):
        self.formats, self.status, self.http_status, self.hang = formats, status, http_status, hang
        self.audio_config = audio_config
        self.players = []
        self.visitor_fetches = 0

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/sw.js_data":
            self.visitor_fetches += 1
            return httpx.Response(200, text=')]}\'[["x","CgtWSVNJVE9SXzEyMyiA%3D%3D"]]')
        self.players.append((json.loads(request.content), dict(request.headers)))
        if len(self.players) <= self.hang:
            await asyncio.sleep(5)
        if self.http_status != 200:
            return httpx.Response(self.http_status, text="<html>Sorry...</html>")
        body = {"playabilityStatus": {"status": self.status, "reason": "nope"}}
        if self.status == "OK":
            body["streamingData"] = {"adaptiveFormats": self.formats}
            if self.audio_config is not None:
                body["playerConfig"] = {"audioConfig": self.audio_config}
        return httpx.Response(200, json=body)


@pytest.fixture()
def yt(monkeypatch):
    """Direct path on a mock transport; yt-dlp records its calls and answers with a fallback URL."""
    holder = {"yt": YouTube(), "ydl": []}

    def client():
        return httpx.AsyncClient(transport=httpx.MockTransport(holder["yt"]))

    def extract(video_id, extractor_args):
        holder["ydl"].append(extractor_args["youtube"].get("player_client"))
        return {"url": "https://rr1.googlevideo.com/videoplayback?expire=1900000000&ydl=1", "ext": "m4a"}

    monkeypatch.setattr(ys, "_direct_client", client)
    monkeypatch.setattr(ys, "_visionos", ys._VISIONOS_FALLBACK)
    monkeypatch.setattr(ys, "_visitor", None)
    monkeypatch.setattr(ys, "_extract_stream", extract)
    monkeypatch.setattr(ys, "DIRECT_HEDGE_SECONDS", 0.1)
    monkeypatch.setattr(ys, "YTDLP_HEDGE_SECONDS", 0.3)
    monkeypatch.setattr(ys, "FAST_RESOLVE_SECONDS", 0.5)
    return holder


def resolve(holder, mock: YouTube | None = None) -> ys.StreamInfo:
    if mock is not None:
        holder["yt"] = mock
    return asyncio.run(ys.resolve_stream(VID))


def test_direct_resolve_picks_m4a_and_skips_ytdlp(yt):
    info = resolve(yt)
    assert info.url == gv(140) and yt["ydl"] == []
    assert info.content_type == "audio/mp4" and info.headers == {"User-Agent": UA}
    assert info.expires_at == 1900000000.0 and info.available_at == 0
    body, headers = yt["yt"].players[0]
    assert body["videoId"] == VID and body["context"]["client"]["clientName"] == "VISIONOS"
    assert headers["x-goog-visitor-id"] == "CgtWSVNJVE9SXzEyMyiA==" and headers["x-youtube-client-name"] == "101"


def test_loudness_comes_from_the_picked_format(yt):
    formats = [fmt(139, quality="AUDIO_QUALITY_LOW", loudnessDb=1.5), fmt(140, loudnessDb=5.71), fmt(251, 'audio/webm', loudnessDb=9.0)]
    info = resolve(yt, YouTube(formats=formats, audio_config={"loudnessDb": 2.0, "perceptualLoudnessDb": -8.29}))
    assert info.url == gv(140) and info.loudness_db == 5.71


def test_loudness_falls_back_to_player_config(yt):
    assert resolve(yt, YouTube(audio_config={"loudnessDb": -3.25})).loudness_db == -3.25
    # Only absolute values: track loudness minus YouTube's target. perceptualLoudnessDb is absolute LKFS, never used.
    absolute = {"perceptualLoudnessDb": -13.01, "trackAbsoluteLoudnessLkfs": -13.01, "loudnessTargetLkfs": -14}
    assert resolve(yt, YouTube(audio_config=absolute)).loudness_db == 0.99
    assert resolve(yt, YouTube(audio_config={"perceptualLoudnessDb": -13.01})).loudness_db is None


def test_missing_or_bad_loudness_is_unknown(yt):
    assert resolve(yt).loudness_db is None
    bad = [fmt(140, loudnessDb=float("nan"))]
    assert resolve(yt, YouTube(formats=bad, audio_config={"loudnessDb": 99.0})).loudness_db is None
    assert resolve(yt, YouTube(formats=[fmt(140, loudnessDb="loud")])).loudness_db is None


def test_ytdlp_resolve_has_no_loudness(yt):
    assert resolve(yt, YouTube(status="LOGIN_REQUIRED")).loudness_db is None


def test_ytdlp_win_keeps_the_loudness_of_an_unusable_direct_answer(yt):
    webm_only = YouTube([fmt(251, 'audio/webm; codecs="opus"')], audio_config={"loudnessDb": 4.5})
    info = resolve(yt, webm_only)
    assert info.url.endswith("&ydl=1") and info.loudness_db == 4.5


def test_fetch_loudness_makes_one_direct_call(yt):
    yt["yt"] = YouTube(audio_config={"loudnessDb": -2.5})
    assert asyncio.run(real_fetch_loudness(VID)) == -2.5
    assert asyncio.run(real_fetch_loudness(VID)) == -2.5  # remembered: no second call
    assert len(yt["yt"].players) == 1


def test_fetch_loudness_failure_is_unknown(yt):
    yt["yt"] = YouTube(status="LOGIN_REQUIRED")
    assert asyncio.run(real_fetch_loudness(VID)) is None
    yt["yt"] = YouTube(http_status=403)
    assert asyncio.run(real_fetch_loudness(VID)) is None


def test_format_string_prefers_aac_mp4_over_webm():
    branches = ys.YDL_FORMAT.split("/")
    webm_ok = branches.index("bestaudio[protocol=https]")
    assert webm_ok == len(branches) - 1
    assert all("ext=m4a" in b or "ext=mp4" in b for b in branches[:webm_ok])
    assert branches[0] == "bestaudio[ext=m4a][protocol=https]"


def test_visitor_id_is_cached(yt):
    resolve(yt)
    resolve(yt)
    assert yt["yt"].visitor_fetches == 1 and len(yt["yt"].players) == 2


def test_format_choice_follows_ytdlp_order(yt):
    original = {"displayName": "English original", "id": "en.4"}
    dubbed = {"displayName": "French", "id": "fr.3", "audioIsDefault": True}
    formats = [
        fmt(140, audioTrack=dubbed, url=gv(140, "&xtags=fr")),
        fmt(140, audioTrack=original, url=gv(140, "&xtags=en")),
        fmt(140, audioTrack=original, isDrc=True, url=gv(140, "&xtags=drc")),
        fmt(139, audioTrack=original, quality="AUDIO_QUALITY_LOW"),
        fmt(251, 'audio/webm; codecs="opus"', audioTrack=original, quality="AUDIO_QUALITY_HIGH"),
    ]
    assert resolve(yt, YouTube(formats)).url == gv(140, "&xtags=en")


@pytest.mark.parametrize("mock", [
    YouTube(status="LOGIN_REQUIRED"),
    YouTube(status="UNPLAYABLE"),
    YouTube(http_status=403),  # Google's "Sorry" page, not JSON
    YouTube([fmt(140, url=None, signatureCipher="s=abc&url=x")]),
    YouTube([fmt(140, url=gv(140, "&n=abc"))]),
    YouTube([fmt(251, 'audio/webm; codecs="opus"')]),  # no m4a: yt-dlp decides
    YouTube([fmt(140, drmFamilies=["WIDEVINE"])]),
])
def test_unusable_direct_answer_falls_back_to_ytdlp(yt, mock):
    info = resolve(yt, mock)
    assert info.url.endswith("&ydl=1") and yt["ydl"] == [["visionos"]] and len(mock.players) == 1


def test_bad_answer_drops_visitor_id(yt):
    resolve(yt, YouTube(status="LOGIN_REQUIRED"))
    assert ys._visitor is None


def test_slow_direct_call_is_hedged_by_a_second_one(yt):
    import time

    mock = YouTube(hang=1)
    t0 = time.monotonic()
    info = resolve(yt, mock)
    assert info.url == gv(140) and len(mock.players) == 2 and yt["ydl"] == []
    assert 0.1 <= time.monotonic() - t0 < 0.3  # second call started at DIRECT_HEDGE_SECONDS, before yt-dlp


def test_stalled_direct_calls_lose_to_ytdlp_visionos(yt):
    import time

    mock = YouTube(hang=2)
    t0 = time.monotonic()
    info = resolve(yt, mock)
    assert info.url.endswith("&ydl=1") and len(mock.players) == 2 and yt["ydl"] == [["visionos"]]
    assert 0.3 <= time.monotonic() - t0 < 0.5  # yt-dlp started at YTDLP_HEDGE_SECONDS


def test_hung_ytdlp_visionos_falls_to_default_clients_in_time(yt, monkeypatch):
    import threading
    import time

    release = threading.Event()

    def extract(video_id, extractor_args):
        client = extractor_args["youtube"].get("player_client")
        yt["ydl"].append(client)
        if client == ["visionos"]:
            release.wait(5)
        return {"url": "https://rr1.googlevideo.com/videoplayback?expire=1900000000&default=1", "ext": "m4a"}

    monkeypatch.setattr(ys, "_extract_stream", extract)
    try:
        t0 = time.monotonic()
        info = resolve(yt, YouTube(hang=2))
        took = time.monotonic() - t0
        # yt-dlp visionos from 0.3 s with 0.5 s: default clients at 0.8 s (never past the old 3 s box)
        assert info.url.endswith("&default=1") and yt["ydl"] == [["visionos"], None] and 0.8 <= took < 1.3
    finally:
        release.set()


def test_hard_direct_error_starts_ytdlp_at_once(yt):
    import time

    t0 = time.monotonic()
    mock = YouTube(http_status=403)
    assert resolve(yt, mock).url.endswith("&ydl=1")
    assert time.monotonic() - t0 < 0.1 and len(mock.players) == 1


def test_visitor_fetch_failure_falls_back(yt):
    def broken(request):
        return httpx.Response(503) if request.url.path == "/sw.js_data" else httpx.Response(500)

    yt["yt"] = broken
    assert resolve(yt).url.endswith("&ydl=1")


def test_client_table_comes_from_ytdlp():
    cfg = ys._load_visionos()
    assert cfg["context"]["client"]["clientName"] == "VISIONOS" and cfg["name"] == 101
    assert cfg["context"]["client"]["userAgent"]


def test_direct_path_off_when_ytdlp_says_visionos_needs_more(yt, monkeypatch):
    monkeypatch.setattr(ys, "_visionos", {})
    assert resolve(yt).url.endswith("&ydl=1") and yt["yt"].players == []
