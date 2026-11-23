import asyncio

import pytest

from app import schemas as s
from app import spotify_match as sm
from app import youtube_service as yt
from app.routers import imports as im


def mk(title, artist, duration, vid=None, source="ytmusic", original=None, album=None):
    vid = vid or f"{title}-{artist}-{duration}"
    return s.Track(id=vid, video_id=vid, source=source, title=title, original_title=original or title,
                   artist=artist, duration=duration, album=album)


def row(title, artist, duration=None, album=None, isrc=None, loose=False):
    return sm.CsvRow(title, artist, album, duration, isrc, loose)


# ---------------------------------------------------------------- cleaning


@pytest.mark.parametrize("raw, clean", [
    ("Bohemian Rhapsody - Remastered 2011", "Bohemian Rhapsody"),
    ("Hotel California - 2013 Remaster", "Hotel California"),
    ("Under Pressure (Single Version; 2017 Remaster)", "Under Pressure"),
    ("Mr. Brightside - Radio Edit", "Mr. Brightside"),
    ("Uptown Funk (feat. Bruno Mars)", "Uptown Funk"),
    ("STAY (with Justin Bieber)", "STAY"),
    ("Lollipop feat. Static Major", "Lollipop"),
    ("Despacito - Remix", "Despacito Remix"),
    ("Song (Live at Wembley)", "Song Live at Wembley"),
    ("Clean", "Clean"),
])
def test_clean_title(raw, clean):
    assert sm.clean_title(raw) == clean


def test_normalize_keeps_non_latin_and_strips_accents():
    assert sm.normalize("Dákiti") == "dakiti"
    assert sm.normalize("紅蓮華") == "紅蓮華"
    assert sm.normalize("Cupid - Twin Ver.") == sm.normalize("Cupid (Twin Version)")
    assert sm.title_similarity(sm.normalize("夜に駆ける"), sm.normalize("紅蓮華")) < 0.3


def test_version_flags_only_in_qualifiers_or_strong_words():
    assert sm.version_flags("Live Forever") == set()
    assert sm.version_flags("Song (Live)") == {"live"}
    assert sm.version_flags("Song - Live at Wembley") == {"live"}
    assert "remix" in sm.version_flags("Song (Rah Mix)")
    assert sm.version_flags("Song - Radio Edit") == set()
    assert {"karaoke", "cover"} <= sm.version_flags("Pretender (カラオケ) [Originally Performed By X]")
    assert sm.version_flags("Song sped up") == {"sped_up"}


def test_artists_from_exportify():
    assert sm.primary_artist("Tyler, The Creator,Kali Uchis") == "Tyler, The Creator"
    assert sm.credited_artists("Earth, Wind & Fire") == ["Earth, Wind & Fire"]
    assert sm.credited_artists("Luis Fonsi;Daddy Yankee") == ["Luis Fonsi", "Daddy Yankee"]
    assert sm.featured_artists("Song (feat. A & B)") == ["A", "B"]
    assert sm.featured_artists("STAY (with Justin Bieber)") == ["Justin Bieber"]
    assert sm.featured_artists("Stay With Me") == [] and sm.featured_artists("Die With A Smile") == []
    assert sm.query_for(row("Stay With Me", "Sam Smith")) == "Stay With Me Sam Smith"


def test_artist_match_is_directional_and_whole_word():
    assert sm.artist_match("Queen", "Queen, David Bowie") == 1.0
    assert sm.artist_match("Queen", "Citizen Queen") < 0.7
    assert sm.artist_match("Oasis", "Various Artists - Oasis Tribute") < 0.7
    assert sm.artist_match("Earth, Wind & Fire", "Earth, Wind & Fire") == 1.0


def test_parse_exportify_isrc_and_track_duration_header():
    raw = b"Track Name,Artist Name(s),Track Duration (ms),ISRC\nBlinding Lights,The Weeknd,200040,us-ug1-19-04206\nX,Y,1000,bad\n"
    rows = sm.parse_exportify(raw)
    assert rows[0].isrc == "USUG11904206" and rows[0].duration == 200.04
    assert rows[1].isrc is None


# ---------------------------------------------------------------- scoring


def test_duration_tiers():
    r = row("Song", "Artist", 200)
    exact, close, off, far = (sm.score_match(r, mk("Song", "Artist", d)) for d in (202, 208, 225, 260))
    assert exact == 1.0 > close > off > far
    assert close >= sm.STOP_THRESHOLD and far < sm.REVIEW_THRESHOLD


def test_version_and_cover_penalties():
    r = row("Song", "Artist", 200)
    studio = mk("Song", "Artist", 200)
    for other in (mk("Song (Live)", "Artist", 200), mk("Song (Slowed + Reverb)", "Artist", 200),
                  mk("Song (Karaoke Version)", "Party Tyme Karaoke", 200), mk("Song", "Vitamin String Quartet", 200)):
        assert sm.score_match(r, other) < sm.REVIEW_THRESHOLD < sm.score_match(r, studio)
    remix_row = row("Song - Remix", "Artist", 200)
    ranked = sm.rank(remix_row, [studio, mk("Song (Remix)", "Artist", 201)])
    assert ranked[0][0].title == "Song (Remix)"


def test_featured_artists_and_alt_titles_win_ties():
    r = row("Levitating (feat. DaBaby)", "Dua Lipa,DaBaby", 203, album="Future Nostalgia")
    plain = mk("Levitating", "Dua Lipa", 204, album="Future Nostalgia")
    feat = mk("Levitating (feat. DaBaby)", "Dua Lipa", 204, album="Future Nostalgia")
    assert sm.rank(r, [plain, feat])[0][0] is feat
    lisa = row("紅蓮華", "LiSA", 239)
    ranked = sm.rank(lisa, [mk("紅蓮華", "aLf", 237), mk("紅蓮華 - Gurenge", "LiSA", 238)])
    assert ranked[0][0].artist == "LiSA" and ranked[1][1] < sm.REVIEW_THRESHOLD


def test_same_artist_different_song_needs_review():
    r = row("Midnight Static Over Harbor Street", "Velvet Harbor Collective", 187)
    assert sm.score_match(r, mk("Midnight between us", "Velvet Harbor", 189)) < sm.REVIEW_THRESHOLD


def test_upgrade_rules():
    video = row("Psycho Killer", "Talking Heads", 268)
    assert sm.upgrade_confidence(video, mk("Psycho Killer", "Talking Heads", 266)) >= sm.UPGRADE_THRESHOLD
    long_intro = sm.upgrade_confidence(video, mk("Psycho Killer", "Talking Heads", 240))
    assert sm.UPGRADE_THRESHOLD <= long_intro < sm.upgrade_confidence(video, mk("Psycho Killer", "Talking Heads", 266))
    assert sm.upgrade_confidence(video, mk("Psycho Killer", "Talking Heads", 300)) == 0  # song longer than video
    assert sm.upgrade_confidence(video, mk("Psycho Killer (Live)", "Talking Heads", 268)) == 0
    assert sm.upgrade_confidence(video, mk("Psycho Killer", "Some Cover Band", 268)) == 0
    ugc = row("Johnny Cash Hurt", "frankierocks1", 218, loose=True)
    assert sm.upgrade_confidence(ugc, mk("Hurt", "Johnny Cash", 217)) >= sm.UPGRADE_THRESHOLD
    assert sm.has_own_version("Song (Sped Up)") and not sm.has_own_version("Artist - Song (Official Video)")


# ---------------------------------------------------------------- cascade


@pytest.fixture()
def net(monkeypatch):
    """Scripted search strategies plus an in-memory cache; records every call."""
    calls: list[tuple[str, str]] = []
    answers: dict[str, object] = {}
    cache: dict[str, object] = {}

    def fake(kind):
        async def search(query, *_):
            calls.append((kind, query))
            ans = answers.get(kind, [])
            if isinstance(ans, list) and ans and isinstance(ans[0], (list, Exception)):
                ans = ans.pop(0)
            if isinstance(ans, Exception):
                raise ans
            return ans(query) if callable(ans) else ans
        return search

    monkeypatch.setattr(yt, "search_songs", fake("songs"))
    monkeypatch.setattr(yt, "search_videos", fake("videos"))
    monkeypatch.setattr(yt, "search_youtube", fake("youtube"))
    monkeypatch.setattr(im, "read_cache", lambda k, ttl: cache.get(k))
    monkeypatch.setattr(im, "write_cache", lambda k, v: cache.__setitem__(k, v))
    monkeypatch.setattr(im, "RETRY_SECONDS", 0)
    return calls, answers, cache


def test_cascade_stops_at_first_confident_strategy(net):
    calls, answers, _ = net
    answers["songs"] = lambda q: [mk("Song", "Artist", 200)] if q == "Song Artist" else []
    result = asyncio.run(im.match_row(row("Song - 2011 Remaster", "Artist", 200)))
    assert result.match.title == "Song" and result.confidence == 1.0
    assert calls == [("songs", "Song Artist")]


def test_cascade_falls_through_to_videos_and_merges_alternatives(net):
    calls, answers, _ = net
    answers["songs"] = [[mk("Song (Live)", "Artist", 260)], [mk("Song (Karaoke)", "Party Tyme Karaoke", 200)]]
    answers["videos"] = [mk("Song", "Artist", 201, source="youtube")]
    result = asyncio.run(im.match_row(row("Song", "Artist", 200)))
    assert [c[0] for c in calls] == ["songs", "songs", "videos"]  # clean+artist, title only, videos
    assert result.match.source == "youtube" and result.confidence >= sm.STOP_THRESHOLD
    assert {t.title for t in result.alternatives} == {"Song (Live)", "Song (Karaoke)"}


def test_isrc_hit_is_verified(net):
    calls, answers, _ = net
    answers["songs"] = lambda q: (
        [mk("Maasi Maasam", "Ilaiyaraaja", 299), mk("Blinding Lights", "The Weeknd", 201)] if q == "USUG11904206" else []
    )
    result = asyncio.run(im.match_row(row("Blinding Lights", "The Weeknd", 200, isrc="USUG11904206")))
    assert calls == [("songs", "USUG11904206")]
    assert result.match.title == "Blinding Lights" and result.alternatives == []  # unrelated ISRC hit dropped


def test_retry_then_youtube_403_tolerated_and_failure_not_cached(net):
    calls, answers, cache = net
    answers["songs"] = [yt.ExtractionError("boom"), [], [], []]
    answers["youtube"] = yt.ExtractionError("HTTP Error 403")
    result = asyncio.run(im.match_row(row("Song", "Artist", 200)))
    assert result.match is None
    assert [c[0] for c in calls] == ["songs", "songs", "songs", "videos", "youtube"]
    assert cache == {}


def test_empty_result_is_not_cached(net):
    calls, _, cache = net
    assert asyncio.run(im.match_row(row("Song", "Artist", 200), "songs")).match is None
    assert cache == {} and [c[0] for c in calls] == ["songs", "songs", "songs"]


def test_cached_result_is_reused(net):
    calls, answers, cache = net
    answers["songs"] = [mk("Song", "Artist", 200)]
    first = asyncio.run(im.match_row(row("Song", "Artist", 200)))
    again = asyncio.run(im.match_row(row("Song", "Artist", 201)))  # same 5 s duration bucket
    assert len(calls) == 1 and again.match == first.match and len(cache) == 1


# ---------------------------------------------------------------- YouTube


def item(title, artist, duration, track=None, official=False, loose=False):
    return yt.ImportItem(track, title, artist, duration, official, loose)


def test_resolve_item_rules(net):
    calls, answers, _ = net
    song = mk("Psycho Killer", "Talking Heads", 261)
    answers["songs"] = [song]
    official = mk("Creep", "Radiohead", 239)
    assert asyncio.run(im.resolve_item(item("Creep", "Radiohead", 239, official, official=True))) == ("kept", official)
    live = mk("Psycho Killer (Live)", "Talking Heads", 300, source="youtube")
    assert asyncio.run(im.resolve_item(item("Psycho Killer (Live)", "Talking Heads", 300, live))) == ("kept", live)
    assert calls == []
    video = mk("Psycho Killer", "Talking Heads", 268, source="youtube", original="Talking Heads - Psycho Killer (with Lyrics)")
    assert asyncio.run(im.resolve_item(item("Psycho Killer", "Talking Heads", 268, video))) == ("upgraded", song)
    assert asyncio.run(im.resolve_item(item("Psycho Killer", "Talking Heads", 265))) == ("replaced", song)
    answers["songs"] = []
    assert asyncio.run(im.resolve_item(item("Gone Song", "Nobody", 100))) == ("missing", None)


def test_import_youtube_reports_counts(login, net, monkeypatch):
    client = login()
    _, answers, _ = net
    keep = mk("Creep", "Radiohead", 239, vid="creep000001")
    video = mk("Psycho Killer", "Talking Heads", 268, vid="video000001", source="youtube")
    song = mk("Psycho Killer", "Talking Heads", 266, vid="song0000001")
    hurt = mk("Hurt", "Johnny Cash", 217, vid="hurt0000001")
    answers["songs"] = lambda q: {"Psycho Killer Talking Heads": [song], "Johnny Cash Hurt": [hurt]}.get(q, [])

    async def fake_items(pid):
        return "Rock", [
            item("Creep", "Radiohead", 239, keep, official=True),
            item("Psycho Killer", "Talking Heads", 268, video),
            item("Johnny Cash Hurt", "frankierocks1", 218, loose=True),
            item("Deleted Thing", "someone", 100, loose=True),
        ]

    monkeypatch.setattr(yt, "playlist_items", fake_items)
    r = client.post("/api/import/youtube", json={"url": "https://music.youtube.com/playlist?list=PLabcdefgh12"})
    assert r.status_code == 200, r.text
    body = r.json()
    rep = body["report"]
    assert (rep["kept"], rep["upgraded"], rep["replaced"], rep["missing"]) == (1, 1, 1, 1)
    assert rep["missingTitles"] == ["Deleted Thing"] and rep["upgrades"][0]["replacement"]["videoId"] == "song0000001"
    assert [e["track"]["videoId"] for e in body["entries"]] == ["creep000001", "song0000001", "hurt0000001"]
