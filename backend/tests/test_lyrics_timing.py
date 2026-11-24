"""Lyric timing: LRC offset and word stamps, ranking synced sources by duration fit."""
import asyncio

import httpx

from app import lyrics as L
from app import schemas as s
from app.lyrics_providers import lrcmux, netease
from app.lyrics_providers.lrc import parse_lrc


def test_lrc_offset_tag_shifts_lines():
    # LRC: a positive offset makes lyrics appear sooner.
    lines = parse_lrc("[offset:+500]\n[00:10.00]a\n[00:00.20]b")
    assert [(l.t, l.text) for l in lines] == [(0.0, "b"), (9.5, "a")]
    assert parse_lrc("[00:10.00]a\n[offset:-250]")[0].t == 10.25


def test_enhanced_lrc_word_stamps_stay_out_of_text():
    lines = parse_lrc("[00:12.00]<00:12.00> Hello <00:12.40> world <00:13.10>")
    assert [(l.t, l.text) for l in lines] == [(12.0, "Hello world")]


def lyr(source):
    return s.Lyrics(synced=[s.LyricLine(t=1.0, text="a")], plain="a", source=source)


def patch(monkeypatch, **results):
    """results: provider -> (delay, their duration or None, Lyrics). The fake runs the matcher."""

    def make(name):
        delay, their_duration, result = results.get(name, (0, None, None))

        async def fake(client, title, artist, matches=None):
            await asyncio.sleep(delay)
            if matches and not matches("Song", "Art", their_duration):
                return None
            return result

        return fake

    async def nothing(*a, **k):
        return None

    for name in ("from_lrclib", "from_lrclib_search", "from_genius", "from_azlyrics"):
        monkeypatch.setattr(L, name, nothing)
    monkeypatch.setattr(lrcmux, "fetch", make("lrcmux"))
    monkeypatch.setattr(netease, "fetch", make("netease"))
    async def from_ytmusic(video_id):
        return await make("ytmusic")(None, None, None), None

    monkeypatch.setattr(L, "from_ytmusic", from_ytmusic)


def find(duration=200.0):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(500))) as c:
            return await L.find_lyrics(c, "dQw4w9WgXcQ", "Song", "Art", duration)

    return asyncio.run(go())


def test_closer_cut_beats_list_order(monkeypatch):
    patch(monkeypatch, lrcmux=(0, 202.5, lyr("lrcmux")), netease=(0.05, 200.3, lyr("netease")))
    assert find().source == "netease"


def test_close_enough_first_hit_does_not_wait(monkeypatch):
    patch(monkeypatch, lrcmux=(0, 200.5, lyr("lrcmux")), netease=(5, 200.0, lyr("netease")))
    assert find().source == "lrcmux"


def test_known_close_gap_beats_unknown(monkeypatch):
    patch(monkeypatch, lrcmux=(0, None, lyr("lrcmux")), netease=(0, 201.5, lyr("netease")))
    assert find().source == "netease"


def test_out_of_tolerance_cut_is_still_rejected(monkeypatch):
    patch(monkeypatch, lrcmux=(0, 210.0, lyr("lrcmux")), ytmusic=(0, None, lyr("ytmusic")))
    assert find().source == "ytmusic"


def test_without_our_duration_order_decides(monkeypatch):
    patch(monkeypatch, lrcmux=(0.05, 150.0, lyr("lrcmux")), netease=(5, 200.0, lyr("netease")))
    assert find(duration=None).source == "lrcmux"  # and returns without waiting on netease
