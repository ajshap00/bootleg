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


# ---------------------------------------------------------------- relaxed title pass


def test_base_title_strips_version_groups_and_keeps_instrumentals_strict():
    assert L.base_title("Someday We’ll All Be Free (Alt Intro & Outro)") == "Someday We’ll All Be Free"
    assert L.base_title("Highs & Lows (Orignial Sample)") == "Highs & Lows"
    assert L.base_title("Song [CDQ] - OG Version") == "Song"
    assert L.base_title("Buildings (Jay-Z & Kanye West)") == "Buildings"
    assert L.base_title("Song (feat. X)") is None  # already the strict lookup title
    assert L.base_title("Song") is None
    assert L.base_title("Someday We'll All Be Free (Instrumental)") is None
    assert L.base_title("Song (Part 2)") is None


def test_title_credits_skip_version_groups():
    assert L.title_credits("Buildings (Jay-Z & Kanye West)") == "Jay-Z & Kanye West"
    assert L.title_credits("Song (with Drake) (Alt Intro & Outro)") == "Drake"
    assert L.title_credits("Highs & Lows (Orignial Sample)") == ""


def test_relaxed_title_match_allows_plural_but_not_numbers_or_strict_remixes():
    want = L._norm("Buildings")
    assert L._title_matches("Building", want, relaxed=True)
    assert not L._title_matches("Building", want)
    assert not L._title_matches("Buildings 2", want, relaxed=True)
    assert L._title_matches("Buildings [V20]", want, relaxed=True)
    assert not L._title_matches("Song (Remix)", L._norm("Song"))


def test_artist_match_uses_any_credit_on_whole_words():
    assert L._artist_matches("kanye", "Kanye West (Ft. JAŸ-Z)")
    assert L._artist_matches("Glowtec, Jay-Z & Kanye West", "JAY-Z")
    assert L._artist_matches("Wale", "Wale & 9th Wonder")
    assert not L._artist_matches("Nas", "Jonas Brothers")


def test_lrclib_search_off_length_hit_gives_plain_only():
    results = [
        {"trackName": "Song", "artistName": "Art", "duration": 2, "syncedLyrics": "[00:01.00] junk"},
        {"trackName": "Song", "artistName": "Art", "duration": 120, "syncedLyrics": "[00:01.00] one\n[00:02.00] two"},
    ]

    async def go():
        async with client(lambda req: httpx.Response(200, json=results)) as c:
            return await L.from_lrclib_search(c, "Song", "Art", 313)

    r = run(go())
    assert r.synced is None and r.plain == "one\ntwo"


def lrclib_and_genius(lrclib_results, genius_hits, seen):
    def handler(req):
        url = str(req.url)
        seen.append((req.url.host, dict(req.url.params)))
        if "lrclib.net/api/search" in url:
            return httpx.Response(200, json=lrclib_results)
        if "search/multi" in url:
            hits = [{"type": "song", "result": {"title": t, "artist_names": a, "url": "https://genius.com/x-lyrics"}}
                    for t, a in genius_hits]
            return httpx.Response(200, json={"response": {"sections": [{"type": "song", "hits": hits}]}})
        if "genius.com/x-lyrics" in url:
            return httpx.Response(200, text=GENIUS_PAGE)
        return httpx.Response(404)

    return handler


def find_offline(monkeypatch, handler, title, artist, duration):
    from app import youtube_service
    from app.lyrics_providers import lrcmux, netease

    async def none(*a, **k):
        return None

    for mod, name in ((lrcmux, "fetch"), (netease, "fetch"), (youtube_service, "lyrics"), (L, "from_azlyrics")):
        monkeypatch.setattr(mod, name, none)

    async def go():
        async with client(handler) as c:
            return await L.find_lyrics(c, "vid", title, artist, duration)

    return run(go())


def test_find_lyrics_relaxed_pass_finds_base_song(monkeypatch):
    seen = []
    results = [{"trackName": "HIGHS AND LOWS", "artistName": "Kanye West", "duration": 111, "plainLyrics": "Highs and lows"}]
    r = find_offline(monkeypatch, lrclib_and_genius(results, [], seen), "Highs & Lows (Orignial Sample)", "Kanye West", 190)
    assert r.source == "lrclib" and r.plain == "Highs and lows" and r.synced is None
    searched = [p.get("track_name") for host, p in seen if host == "lrclib.net" and "track_name" in p]
    assert searched[-1] == "Highs and Lows"


def test_find_lyrics_relaxed_genius_plural_with_credited_artist(monkeypatch):
    seen = []
    handler = lrclib_and_genius([], [("Building 2", "Kanye West"), ("Building", "Kanye West (Ft. JAY-Z)")], seen)
    r = find_offline(monkeypatch, handler, "Buildings (Jay-Z & Kanye West)", "Glowtec", 243)
    assert r.source == "genius"
    assert ("genius.com", {"q": "Glowtec Buildings"}) in seen


def test_find_lyrics_retries_relaxed_pass_with_title_credits(monkeypatch):
    seen = []

    def handler(req):
        if "search/multi" in str(req.url) and req.url.params["q"] != "Jay-Z Buildings":
            seen.append(req.url.params["q"])
            return httpx.Response(200, json={"response": {"sections": []}})
        return lrclib_and_genius([], [("Building", "Kanye West (Ft. JAY-Z)")], seen)(req)

    r = find_offline(monkeypatch, handler, "Buildings (Jay-Z & Kanye West)", "Glowtec", 243)
    assert r.source == "genius" and "Glowtec Buildings" in seen


def test_find_lyrics_relaxed_pass_still_rejects_wrong_artist_and_instrumentals(monkeypatch):
    results = [{"trackName": "Song", "artistName": "Someone Else", "plainLyrics": "nope"}]
    handler = lrclib_and_genius(results, [("Song", "Someone Else")], [])
    assert find_offline(monkeypatch, handler, "Song (Alt Intro)", "Art", 200) is None
    ok = [{"trackName": "Song", "artistName": "Art", "plainLyrics": "words"}]
    seen = []
    assert find_offline(monkeypatch, lrclib_and_genius(ok, [], seen), "Song (Instrumental)", "Art", 200) is None


def test_title_credits_reads_unbracketed_feat_tail():
    assert L.title_credits("Buildings ft JayZ") == "JayZ"
    assert L.title_credits("Song feat. A & B") == "A & B"
    assert L.title_credits("Song (with Jay-Z)") == "Jay-Z"


def test_artist_match_ignores_spacing_and_punctuation():
    assert L._artist_matches("Glowtec, JayZ", "Kanye West & JAY-Z")
    assert not L._artist_matches("Nas", "Jonas Brothers")
