"""Synced lyrics only when their timing fits the audio that plays; the "Synced" row tag uses the same rule."""
import asyncio

import httpx

from app import lyrics as L
from app import lyrics_sync
from app import schemas as s
from app.lyrics_providers import lrcmux, netease
from app.routers import catalog

LINES = [s.LyricLine(t=5.0, text="one"), s.LyricLine(t=180.0, text="two")]


def run(coro):
    return asyncio.run(coro)


def client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_rule_keeps_close_cuts_and_drops_other_versions():
    assert L.synced_fits(L.timing(LINES, 201.0), 200.0)
    assert L.synced_fits(L.timing(LINES, 198.0), 200.0)
    assert not L.synced_fits(L.timing(LINES, 203.0), 200.0)  # another cut: 3 s off
    assert not L.synced_fits(L.timing(LINES, None), 200.0)  # the source's length unknown
    assert not L.synced_fits(L.timing(LINES, 200.0), None)  # our length unknown
    assert not L.synced_fits(L.timing(LINES, 200.0, trusted=False), 200.0)
    assert not L.synced_fits(L.timing(LINES, 179.0), 180.0)  # last line after the end
    assert L.synced_fits(L.timing(LINES, None, exact=True), 200.0)  # YT Music's audio track
    assert not L.synced_fits(None, 200.0)


def test_timing_copied_onto_another_cuts_record_is_not_trusted():
    # Live LRCLIB shape (City In The Sky): one timing filed under several lengths.
    lrc = "[00:00.58]a\n[03:50.72]b"
    lengths = [273.0, 276.0, 243.6, 282.8, 266.9, 359.1, 273.65, 233.4]
    results = [{"syncedLyrics": lrc, "duration": d} for d in lengths] + [{"syncedLyrics": "[00:01.00]x", "duration": 100}]
    trusted = L._trusted_lengths(results)
    assert not any(trusted[:8])  # no length holds a majority: the timing fits no cut for sure
    assert trusted[-1]  # a timing filed once is judged on its length


def test_majority_length_wins_and_too_short_records_have_no_vote():
    # Live shapes: Devil In A New Dress (one timing ending at 325.79 s under 169-353 s records) and Monster.
    devil = "[00:02.87]a\n[05:25.79]b"
    results = [{"syncedLyrics": devil, "duration": d} for d in (353.0, 352.0, 169.0, 172.0, 170.0)]
    assert L._trusted_lengths(results) == [True, True, False, False, False]
    monster = "[00:09.28]a\n[03:36.21]b"
    results = [{"syncedLyrics": monster, "duration": d} for d in (219.0, 219.0, 200.0, 205.0, 227.0, 231.0, 219.0)]
    assert L._trusted_lengths(results) == [True, True, False, False, False, False, True]
    # Copied once onto another cut's record: a 1-1 tie trusts neither.
    results = [{"syncedLyrics": monster, "duration": d} for d in (219.0, 240.0)]
    assert L._trusted_lengths(results) == [False, False]


def search(results, duration):
    async def go():
        async with client(lambda req: httpx.Response(200, json=results)) as c:
            return await L.from_lrclib_search(c, "Song", "Art", duration)

    return run(go())


def test_search_match_keeps_synced():
    got = search([{"trackName": "Song", "artistName": "Art", "duration": 201, "syncedLyrics": "[00:02.00]good"}], 200)
    assert got.synced[0].text == "good" and L.timing_of(got).duration == 201


def test_mismatched_length_drops_synced_and_keeps_words():
    got = search([{"trackName": "Song", "artistName": "Art", "duration": 230, "syncedLyrics": "[00:02.00]sped"}], 200)
    assert got.synced is None and got.plain == "sped"
    got = search([{"trackName": "Song", "artistName": "Art", "duration": 200, "syncedLyrics": "[00:02.00]x", "plainLyrics": "words"}], None)
    assert got.synced is None and got.plain == "words"  # our length unknown


def patch_only(monkeypatch, yt_type=None, **results):
    calls = []

    def make(name):
        async def fake(*args, **kwargs):
            calls.append(name)
            found = results.get(name)
            if len(args) == 4 and found is not None:
                args[3]("Song", "Art", results.get(name + "_length"))
            return found

        return fake

    for name in ("from_lrclib", "from_lrclib_search", "from_genius", "from_azlyrics"):
        monkeypatch.setattr(L, name, make(name))
    monkeypatch.setattr(lrcmux, "fetch", make("lrcmux"))
    monkeypatch.setattr(netease, "fetch", make("netease"))

    async def from_ytmusic(video_id):
        return await make("ytmusic")(video_id), yt_type

    monkeypatch.setattr(L, "from_ytmusic", from_ytmusic)
    return calls


def lyr(source, plain=None):
    return s.Lyrics(synced=list(LINES), plain=plain, source=source)


def lookup(video_id="dQw4w9WgXcQ", title="Song", duration=200.0, **kw):
    async def go():
        async with client(lambda req: httpx.Response(500)) as c:
            return await L.lookup_lyrics(c, video_id, title, "Art", duration, **kw)

    return run(go())


def test_music_video_gets_plain_from_yt_music_timing(monkeypatch):
    patch_only(monkeypatch, yt_type="MUSIC_VIDEO_TYPE_OMV", ytmusic=lyr("ytmusic"))
    got = lookup()
    assert got.lyrics.synced is None and got.lyrics.plain == "one\ntwo" and got.timing is None


def test_audio_track_keeps_yt_music_timing(monkeypatch):
    patch_only(monkeypatch, yt_type=L.YT_ATV, ytmusic=lyr("ytmusic"))
    got = lookup()
    assert got.lyrics.synced and got.timing.exact


def test_provider_without_a_length_gives_plain(monkeypatch):
    patch_only(monkeypatch, lrcmux=lyr("lrcmux"), lrcmux_length=None)
    got = lookup(video_id="sc:1")
    assert got.lyrics.source == "lrcmux" and got.lyrics.synced is None


def test_provider_with_close_length_keeps_synced(monkeypatch):
    patch_only(monkeypatch, netease=lyr("netease"), netease_length=201.0)
    got = lookup(video_id="sc:1")
    assert got.lyrics.synced and got.timing.duration == 201.0


def test_mixtape_segment_never_synced(monkeypatch):
    patch_only(monkeypatch, netease=lyr("netease"), netease_length=200.0)
    got = lookup(video_id="dQw4w9WgXcQ@600")
    assert got.lyrics.synced is None and got.lyrics.plain


def test_other_version_title_gets_plain_from_base_song(monkeypatch):
    calls = []

    async def fake_lookup(client, video_id, title, artist, duration, relaxed=False):
        calls.append(title)
        if not relaxed:
            return None
        found = s.Lyrics(synced=list(LINES), source="lrclib")
        found._timing = L.timing(LINES, 200.0)
        return found

    monkeypatch.setattr(L, "_lookup", fake_lookup)
    got = lookup(title="Song (Alt Intro)")
    assert calls[-1] == "Song" and got.lyrics.synced is None and got.lyrics.plain == "one\ntwo"


def test_synced_only_lookup_skips_plain_text_sites_and_youtube(monkeypatch):
    calls = patch_only(monkeypatch)
    lookup(synced_only=True)
    assert not {"from_genius", "from_azlyrics", "ytmusic"} & set(calls)


def test_route_records_timing_and_tag_uses_the_same_rule(login, client, monkeypatch):
    login()
    catalog.lyrics_cache.clear()
    found = s.Lyrics(synced=list(LINES), source="lrclib")
    timing = L.timing(LINES, 201.0)

    async def fake(*_a, **_k):
        return L.LyricsLookup(found, True, timing)

    monkeypatch.setattr(catalog.lyrics_mod, "lookup_lyrics", fake)
    r = client.get("/api/lyrics", params={"videoId": "abcdefghijk", "title": "Song", "artist": "Art", "duration": 200})
    assert r.status_code == 200 and r.json()["synced"]
    tracks = [
        {"videoId": "abcdefghijk", "duration": 200},  # the version that was looked up
        {"videoId": "unknownvid1", "duration": 200},  # never looked up: no tag
    ]
    assert client.post("/api/lyrics/synced", json={"tracks": tracks}).json() == {"ids": ["abcdefghijk"]}
    # The same id at another length (a different cut) fails the rule.
    other = [{"videoId": "abcdefghijk", "duration": 230}]
    assert client.post("/api/lyrics/synced", json={"tracks": other}).json() == {"ids": []}


def test_warm_stores_lookups_and_skips_known(login, client, monkeypatch):
    calls = []

    async def fake(_c, video_id, title, artist, duration, synced_only=False):
        calls.append((video_id, synced_only))
        return L.LyricsLookup(None, True, None)

    monkeypatch.setattr(L, "lookup_lyrics", fake)
    track = s.Track(id="sc:9", video_id="sc:9", source="soundcloud", title="Song", original_title="Song", artist="Art", duration=200)
    resolve = track.model_copy(update={"id": "spotify:x", "video_id": "spotify:x"})
    assert lyrics_sync.lyrics_id(resolve) is None
    job = lyrics_sync.Job("sc:9", "Song", "Art", 200)
    assert run(lyrics_sync.warm_one(httpx.AsyncClient(), job))
    assert not run(lyrics_sync.warm_one(httpx.AsyncClient(), job))  # stored "none fit", still fresh
    assert calls == [("sc:9", True)]


def test_tag_asks_queue_unknown_rows_for_the_warm_up(login, client, monkeypatch):
    login()
    monkeypatch.setattr(lyrics_sync, "WARM", True)
    body = {"tracks": [
        {"videoId": "abcdefghijk", "duration": 230, "title": "Song", "artist": "Art"},
        {"videoId": "bcdefghijkl", "duration": 230},  # no title/artist: nothing to look it up by
    ]}
    assert client.post("/api/lyrics/synced", json=body).json() == {"ids": []}
    assert [j.vid for j in lyrics_sync._queue] == ["abcdefghijk"]
