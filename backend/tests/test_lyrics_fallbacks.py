import asyncio
import time

import httpx

from app import lyrics as L

GENIUS_PAGE = """<html><body>
<div data-lyrics-container="true" class="Lyrics__Container"><div class="LyricsHeader__Container" data-exclude-from-selection="true"><h2>Header</h2><div>junk</div></div>[Verse 1]<br/>Hello <a href="/x"><span>world</span></a><br/><i>Second</i> line &amp; more<br/></div>
<div data-lyrics-container="true">[Chorus]<br>La la<br><br>You might also like<br>Last line<div>3Embed</div></div>
</body></html>"""
GENIUS_PAGE_HEADER = (
    '<div data-lyrics-container="true">12 ContributorsGod\'s Plan Lyrics<br>[Intro]<br>Yeah<br>Embed</div>'
)
AZ_PAGE = """<html><div class="ringtone"></div>
<!-- Usage of azlyrics.com content by any third-party lyrics provider is prohibited -->
<div>
<i>[Intro]</i><br>
Line one<br>
Line &amp; two<br>
</div><div>other</div></html>"""


def run(coro):
    return asyncio.run(coro)


def client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_lyric_title_cleaning():
    assert L.lyric_title("Song (feat. X) [Official Video] (Prod. Y)") == "Song"
    assert L._norm_title("Rock & Roll") == L._norm_title("Rock and Roll")


def test_lrclib_search_picks_synced_in_duration_window():
    results = [
        {"trackName": "Song", "artistName": "Art", "duration": 300, "syncedLyrics": "[00:01.00] far"},
        {"trackName": "Song", "artistName": "Art", "duration": 201, "plainLyrics": "plain only"},
        {"trackName": "Song (Remix)", "artistName": "Art", "duration": 200, "syncedLyrics": "[00:01.00] remix"},
        {"trackName": "Song", "artistName": "Art", "duration": 199, "syncedLyrics": "[00:02.00] good"},
    ]

    def handler(req):
        assert req.url.params["track_name"] == "Song"
        return httpx.Response(200, json=results)

    async def go():
        async with client(handler) as c:
            return await L.from_lrclib_search(c, "Song (feat. Z)", "Art", 200)

    r = run(go())
    assert r.source == "lrclib" and r.synced[0].text == "good"


def test_lrclib_search_rejects_wrong_artist():
    def handler(req):
        return httpx.Response(200, json=[{"trackName": "Song", "artistName": "Other", "plainLyrics": "x"}])

    async def go():
        async with client(handler) as c:
            return await L.from_lrclib_search(c, "Song", "Art", None)

    assert run(go()) is None


def genius_handler(title, artist, page=GENIUS_PAGE):
    def handler(req):
        if "search/multi" in str(req.url):
            hit = {"result": {"title": title, "url": "https://genius.com/x-lyrics", "primary_artist": {"name": artist}}}
            return httpx.Response(200, json={"response": {"sections": [{"type": "top_hit", "hits": [{"type": "song", **hit}]}]}})
        return httpx.Response(200, text=page)

    return handler


def test_genius_accepts_match_and_extracts():
    async def go():
        async with client(genius_handler("Song", "Drake")) as c:
            return await L.from_genius(c, "Song (feat. Z)", "Drake & Future")

    r = run(go())
    assert r.source == "genius"
    assert r.plain == "[Verse 1]\nHello world\nSecond line & more\n\n[Chorus]\nLa la\n\nLast line"


def test_genius_rejects_wrong_artist_and_remix():
    async def go(title, artist):
        async with client(genius_handler(title, artist)) as c:
            return await L.from_genius(c, "Song", "Drake")

    assert run(go("Song", "Someone Else")) is None
    assert run(go("Song (Remix)", "Drake")) is None


def test_genius_header_removed():
    assert L.extract_genius_lyrics(GENIUS_PAGE_HEADER) == "[Intro]\nYeah"


def test_azlyrics_extract_and_slug():
    seen = []

    def handler(req):
        seen.append(str(req.url))
        return httpx.Response(200, text=AZ_PAGE)

    async def go():
        async with client(handler) as c:
            return await L.from_azlyrics(c, "Song (feat. Z)", "The Weeknd")

    r = run(go())
    assert seen == ["https://www.azlyrics.com/lyrics/weeknd/song.html"]
    assert r.source == "azlyrics" and r.plain == "[Intro]\nLine one\nLine & two"


def test_azlyrics_block_page_and_backoff(monkeypatch):
    monkeypatch.setattr(L, "_az_blocked_until", 0.0)
    calls = []

    def handler(req):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(200, text="<html>Please solve this CAPTCHA</html>")
        if len(calls) == 2:
            return httpx.Response(429)
        return httpx.Response(200, text=AZ_PAGE)

    async def go():
        async with client(handler) as c:
            return [await L.from_azlyrics(c, "Song", "Art") for _ in range(3)]

    a, b, c3 = run(go())
    assert a is None and b is None and c3 is None
    assert len(calls) == 2  # third skipped by backoff
    assert L._az_blocked_until > time.time() + 5 * 3600
    monkeypatch.setattr(L, "_az_blocked_until", 0.0)
