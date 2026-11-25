import asyncio
import json
import time
from types import SimpleNamespace

import httpx

from app import lyrics as L
from app import schemas as s
from app.lyrics_providers import lrcmux, netease

# Shapes recorded from the live APIs (trimmed).
LRCMUX_BODY = {
    "track": {"isrc": "USUG11904206", "title": "Blinding Lights", "artist": "The Weeknd", "album": "After Hours", "duration": 200},
    "meta": {"source": {"id": "deezer", "name": "Deezer"}, "level": "line"},
    "lines": [
        {"text": "Yeah", "start": 13747, "end": 13922},
        {"text": "I've been tryna call", "start": 27462, "end": 28375},
        {"text": "I've been on my own for long enough", "start": 30250, "end": 32212},
    ],
}
NETEASE_SEARCH = {
    "result": {
        "songs": [
            {"id": 1478647775, "name": "Blinding Lights (Chromatics Remix)", "artists": [{"name": "The Weeknd"}], "duration": 261239},
            {"id": 2027162148, "name": "Blinding Lights", "artists": [{"name": "The Weeknd"}], "duration": 253365},
            {"id": 1406633327, "name": "Blinding Lights", "artists": [{"name": "The Weeknd"}], "duration": 200045},
        ]
    },
    "code": 200,
}
NETEASE_LYRIC = {
    "lrc": {
        "version": 9,
        "lyric": "[00:00.000] 制作人 : The Weeknd/Max Martin\n[00:01.000] 作词 : Max Martin\n"
        "[00:02.000] 作曲 : Max Martin\n[00:13.564]Yeah\n[00:14.231]\n[00:27.244]I've been tryna call\n",
    },
    "code": 200,
}
NETEASE_BLOCKED = {"code": -462, "data": {"verifyType": 50}, "message": "请绑定手机后再试哦~"}


def run(coro):
    return asyncio.run(coro)


def client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def matcher(duration=200.0):
    return L._Matcher("Blinding Lights", "The Weeknd", duration)


def lrcmux_handler(body, status=200, seen=None):
    def handler(req):
        if seen is not None:
            seen.append(req)
        return httpx.Response(status, json=body)

    return handler


def test_lrcmux_parses_line_timing():
    seen = []

    async def go():
        async with client(lrcmux_handler(LRCMUX_BODY, seen=seen)) as c:
            return await lrcmux.fetch(c, "Blinding Lights", "The Weeknd", matcher())

    got = run(go())
    assert got.source == "lrcmux"
    assert [(l.t, l.text) for l in got.synced] == [(13.747, "Yeah"), (27.462, "I've been tryna call"), (30.25, "I've been on my own for long enough")]
    assert got.plain.startswith("Yeah\nI've been tryna call")
    assert seen[0].url.params["level"] == "line" and "sources" not in seen[0].url.params


def test_lrcmux_rejects_wrong_track_and_errors():
    other = {**LRCMUX_BODY, "track": {**LRCMUX_BODY["track"], "artist": "Someone Else"}}

    async def go(handler):
        async with client(handler) as c:
            return await lrcmux.fetch(c, "Blinding Lights", "The Weeknd", matcher())

    assert run(go(lrcmux_handler(other))) is None
    assert run(go(lrcmux_handler({"title": "Bad Request"}, status=400))) is None
    assert run(go(lambda req: httpx.Response(200, text="not json"))) is None

    def boom(req):
        raise httpx.ConnectError("down")

    assert run(go(boom)) is None


def netease_handler(search=NETEASE_SEARCH, lyric=NETEASE_LYRIC, seen=None):
    def handler(req):
        if seen is not None:
            seen.append(req)
        if req.url.path == "/api/search/pc":
            return httpx.Response(200, content=json.dumps(search).encode())
        return httpx.Response(200, content=json.dumps(lyric).encode())

    return handler


def test_netease_picks_matching_song_and_strips_credits():
    seen = []

    async def go():
        async with client(netease_handler(seen=seen)) as c:
            return await netease.fetch(c, "Blinding Lights", "The Weeknd", matcher())

    got = run(go())
    assert got.source == "netease"
    assert [(l.t, l.text) for l in got.synced] == [(13.564, "Yeah"), (14.231, ""), (27.244, "I've been tryna call")]
    # remix (title) and live (duration 253 s vs 200 s) are skipped
    assert seen[1].url.params["id"] == "1406633327"
    assert "NMTID=" in seen[0].headers["cookie"]


def test_netease_misses():
    async def go(handler, m=None):
        async with client(handler) as c:
            return await netease.fetch(c, "Blinding Lights", "The Weeknd", m or matcher())

    assert run(go(netease_handler(search=NETEASE_BLOCKED))) is None
    assert run(go(netease_handler(lyric={"nolyric": True, "code": 200}))) is None
    assert run(go(netease_handler(lyric={"lrc": {"lyric": "[00:00.00]纯音乐，请欣赏"}}))) is None
    assert run(go(netease_handler(), L._Matcher("Blinding Lights", "Other Artist", None))) is None


def test_netease_plain_lyric_without_timestamps():
    got = netease.lyrics_from_lrc("作词 : X\nLine one\nLine two")
    assert got.synced is None and got.plain == "Line one\nLine two"


SYNCED = [s.LyricLine(t=1.0, text="a")]


def lyr(source, synced=False, length=200.0):
    """A provider result; LRCLIB's synced lines are marked as timed to a `length` s record."""
    found = s.Lyrics(synced=SYNCED if synced else None, plain="a", source=source)
    if synced and source == "lrclib":
        found._timing = L.timing(SYNCED, length)
    return found


def patch_sources(monkeypatch, yt_type=None, **behaviours):
    """behaviours: name -> (delay_seconds, result or Exception). Records call order.
    `yt_type`: the YT Music video type the watched track reports (L.YT_ATV for an audio track)."""
    calls = []

    def make(name):
        delay, result = behaviours.get(name, (0, None))

        async def fake(*args, **kwargs):
            calls.append(name)
            await asyncio.sleep(delay)
            if isinstance(result, Exception):
                raise result
            if len(args) == 4 and callable(args[3]):  # lrcmux / netease: their track is 200 s long
                args[3]("Blinding Lights", "The Weeknd", 200.0)
            return result

        return fake

    monkeypatch.setattr(L, "from_lrclib", make("lrclib"))
    monkeypatch.setattr(L, "from_lrclib_search", make("lrclib_search"))
    monkeypatch.setattr(lrcmux, "fetch", make("lrcmux"))
    monkeypatch.setattr(netease, "fetch", make("netease"))
    yt = make("ytmusic")

    async def from_ytmusic(video_id):
        return await yt(video_id), yt_type

    monkeypatch.setattr(L, "from_ytmusic", from_ytmusic)
    monkeypatch.setattr(L, "from_genius", make("genius"))
    monkeypatch.setattr(L, "from_azlyrics", make("azlyrics"))
    return calls


YT_ID = "dQw4w9WgXcQ"


def find(video_id=YT_ID):
    return lookup(video_id).lyrics


def lookup(video_id=YT_ID):
    async def go():
        async with client(lambda req: httpx.Response(500)) as c:
            return await L.lookup_lyrics(c, video_id, "Blinding Lights", "The Weeknd", 200.0)

    return run(go())


def test_lrclib_synced_short_circuits(monkeypatch):
    calls = patch_sources(monkeypatch, lrclib_search=(0, lyr("lrclib", synced=True)))
    assert find().source == "lrclib"
    assert not {"lrclib", "lrcmux", "netease", "genius"} & set(calls)


def test_lrclib_exact_get_only_when_search_finds_nothing(monkeypatch):
    calls = patch_sources(monkeypatch, lrclib=(0, lyr("lrclib", synced=True)))
    assert find().source == "lrclib"
    assert calls.index("lrclib_search") < calls.index("lrclib")


def test_plain_lrclib_keeps_looking_for_synced(monkeypatch):
    calls = patch_sources(monkeypatch, lrclib=(0, lyr("lrclib")), netease=(0, lyr("netease", synced=True)))
    assert find().source == "netease"
    assert "genius" not in calls


def test_order_beats_arrival(monkeypatch):
    patch_sources(
        monkeypatch,
        lrcmux=(0.2, lyr("lrcmux", synced=True)),
        netease=(0, lyr("netease", synced=True)),
    )
    assert find().source == "lrcmux"


def test_budget_expiry_falls_through_to_later_finished_provider(monkeypatch):
    monkeypatch.setattr(L, "SYNCED_BUDGET", 0.2)
    patch_sources(monkeypatch, lrcmux=(5, lyr("lrcmux", synced=True)), netease=(0, lyr("netease", synced=True)))
    assert find().source == "netease"


def test_provider_timeout_and_errors_are_misses(monkeypatch):
    monkeypatch.setattr(L, "PROVIDER_TIMEOUT", 0.1)
    calls = patch_sources(
        monkeypatch,
        lrcmux=(0, RuntimeError("boom")),
        netease=(1, lyr("netease", synced=True)),
        ytmusic=(0, lyr("ytmusic")),
    )
    got = find()
    assert got.source == "ytmusic" and got.synced is None
    assert "genius" not in calls


def test_first_plain_by_order_when_nothing_synced(monkeypatch):
    patch_sources(monkeypatch, lrclib_search=(0, lyr("lrclib")), netease=(0, lyr("netease")))
    assert find().source == "lrclib"


def test_genius_then_azlyrics_only_when_nothing_found(monkeypatch):
    calls = patch_sources(monkeypatch, azlyrics=(0, lyr("azlyrics")), genius=(0, ValueError("x")))
    assert find().source == "azlyrics"
    assert calls[-2:] == ["genius", "azlyrics"]


def test_exact_ytmusic_audio_track_beats_lrclib_fast_path(monkeypatch):
    calls = patch_sources(
        monkeypatch, yt_type=L.YT_ATV, lrclib=(0, lyr("lrclib", synced=True)), ytmusic=(0.05, lyr("ytmusic", synced=True))
    )
    assert find().source == "ytmusic"
    assert "lrcmux" not in calls


def test_lrclib_hit_does_not_wait_long_for_slow_ytmusic(monkeypatch):
    monkeypatch.setattr(L, "YT_GRACE", 0.1)
    patch_sources(monkeypatch, yt_type=L.YT_ATV, lrclib=(0, lyr("lrclib", synced=True)), ytmusic=(5, lyr("ytmusic", synced=True)))
    started = time.monotonic()
    assert find().source == "lrclib"
    assert time.monotonic() - started < 1


def test_ytmusic_music_video_does_not_beat_lrclib(monkeypatch):
    patch_sources(
        monkeypatch, yt_type="MUSIC_VIDEO_TYPE_OMV", lrclib=(0, lyr("lrclib", synced=True)), ytmusic=(0, lyr("ytmusic", synced=True))
    )
    assert find().source == "lrclib"


def test_exact_ytmusic_beats_other_synced_providers(monkeypatch):
    patch_sources(
        monkeypatch, yt_type=L.YT_ATV, lrcmux=(0, lyr("lrcmux", synced=True)), ytmusic=(0.05, lyr("ytmusic", synced=True))
    )
    assert find().source == "ytmusic"


def test_ytmusic_only_asked_for_plain_youtube_ids(monkeypatch):
    for video_id in (f"{YT_ID}@30", "spotify:4uLU6hMCjMI75M1A2tKUQC", "itunes:123", "sc:12345", None):
        calls = patch_sources(monkeypatch, ytmusic=(0, lyr("ytmusic", synced=True)))
        find(video_id)
        assert "ytmusic" not in calls, video_id


def test_lookup_reports_incomplete_when_a_provider_times_out(monkeypatch):
    monkeypatch.setattr(L, "PROVIDER_TIMEOUT", 0.1)
    patch_sources(monkeypatch, lrclib=(0, lyr("lrclib")), netease=(1, lyr("netease", synced=True)))
    got = lookup()
    assert got.lyrics.source == "lrclib" and got.lyrics.synced is None
    assert got.complete is False


def test_lookup_complete_when_every_provider_answered(monkeypatch):
    patch_sources(monkeypatch, lrclib=(0, lyr("lrclib")))
    got = lookup()
    assert got.lyrics.source == "lrclib" and got.complete is True


def test_ytmusic_blocking_reports_the_watched_track_video_type(monkeypatch):
    from app import youtube_service

    class FakeYtm:
        def get_watch_playlist(self, video_id, limit=1):
            return {"lyrics": "MPLYt_x", "tracks": [{"videoId": "other", "videoType": "MUSIC_VIDEO_TYPE_OMV"},
                                                    {"videoId": YT_ID, "videoType": L.YT_ATV}]}

        def get_lyrics(self, browse_id, timestamps=False):
            return {"lyrics": [SimpleNamespace(text="Hello", start_time=1500)]}

    monkeypatch.setattr(youtube_service, "_ytmusic", FakeYtm)
    found, video_type = L._ytmusic_blocking(YT_ID)
    assert video_type == L.YT_ATV
    assert found.synced[0].t == 1.5 and found.source == "ytmusic"
