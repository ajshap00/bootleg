import asyncio
import json

import httpx

from app import lyrics as L
from app import schemas as s
from app import youtube_service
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
    return L._matcher("Blinding Lights", "The Weeknd", duration)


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
    assert run(go(netease_handler(), L._matcher("Blinding Lights", "Other Artist", None))) is None


def test_netease_plain_lyric_without_timestamps():
    got = netease.lyrics_from_lrc("作词 : X\nLine one\nLine two")
    assert got.synced is None and got.plain == "Line one\nLine two"


SYNCED = [s.LyricLine(t=1.0, text="a")]


def lyr(source, synced=False):
    return s.Lyrics(synced=SYNCED if synced else None, plain="a", source=source)


def patch_sources(monkeypatch, **behaviours):
    """behaviours: name -> (delay_seconds, result or Exception). Records call order."""
    calls = []

    def make(name):
        delay, result = behaviours.get(name, (0, None))

        async def fake(*args, **kwargs):
            calls.append(name)
            await asyncio.sleep(delay)
            if isinstance(result, Exception):
                raise result
            return result

        return fake

    monkeypatch.setattr(L, "from_lrclib", make("lrclib"))
    monkeypatch.setattr(L, "from_lrclib_search", make("lrclib_search"))
    monkeypatch.setattr(lrcmux, "fetch", make("lrcmux"))
    monkeypatch.setattr(netease, "fetch", make("netease"))
    monkeypatch.setattr(youtube_service, "lyrics", make("ytmusic"))
    monkeypatch.setattr(L, "from_genius", make("genius"))
    monkeypatch.setattr(L, "from_azlyrics", make("azlyrics"))
    return calls


def find():
    async def go():
        async with client(lambda req: httpx.Response(500)) as c:
            return await L.find_lyrics(c, "vid", "Blinding Lights", "The Weeknd", 200.0)

    return run(go())


def test_lrclib_synced_short_circuits(monkeypatch):
    calls = patch_sources(monkeypatch, lrclib=(0, lyr("lrclib", synced=True)))
    assert find().source == "lrclib"
    assert calls == ["lrclib"]


def test_plain_lrclib_keeps_looking_for_synced(monkeypatch):
    calls = patch_sources(monkeypatch, lrclib=(0, lyr("lrclib")), netease=(0, lyr("netease", synced=True)))
    assert find().source == "netease"
    assert "genius" not in calls


def test_order_beats_arrival(monkeypatch):
    patch_sources(
        monkeypatch,
        lrcmux=(0.2, lyr("lrcmux", synced=True)),
        netease=(0, lyr("netease", synced=True)),
        ytmusic=(0, lyr("ytmusic", synced=True)),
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
