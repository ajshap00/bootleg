"""Parallel cascade on the play path: same answer as sequential, sooner; bulk stays sequential."""
import asyncio

import pytest

from app import schemas as s
from app import spotify_match as sm
from app import youtube_service as yt
from app.routers import imports as im

ISRC = "USUG11904206"


def mk(title, artist, duration, vid, source="ytmusic"):
    return s.Track(id=vid, video_id=vid, source=source, title=title, original_title=title,
                   artist=artist, duration=duration)


def song_row():
    # isrc, songs ("Song Artist"), songs_alt ("Song" cleaned), videos, soundcloud, youtube
    return sm.CsvRow("Song - Remastered", "Artist", None, 200, ISRC)


@pytest.fixture()
def fake(monkeypatch):
    """Searches keyed by (kind, query): each answer is (delay seconds, result list or exception).
    Records start order and the most calls in flight at once."""
    state = {"answers": {}, "started": [], "inflight": 0, "peak": 0, "cancelled": []}

    def search(kind):
        async def run(query, *_):
            key = (kind, query)
            state["started"].append(key)
            state["inflight"] += 1
            state["peak"] = max(state["peak"], state["inflight"])
            try:
                delay, ans = state["answers"].get(key, (0, []))
                if callable(ans):
                    ans = ans()
                await asyncio.sleep(delay)
                if isinstance(ans, Exception):
                    raise ans
                return ans
            except asyncio.CancelledError:
                state["cancelled"].append(key)
                raise
            finally:
                state["inflight"] -= 1
        return run

    monkeypatch.setattr(yt, "search_songs", search("songs"))
    monkeypatch.setattr(yt, "search_videos", search("videos"))
    monkeypatch.setattr(yt, "search_youtube", search("youtube"))
    monkeypatch.setattr(im.sc, "search_tracks", search("soundcloud"))
    cache: dict = {}
    monkeypatch.setattr(im, "read_cache", lambda k, ttl: cache.get(k))
    monkeypatch.setattr(im, "write_cache", lambda k, v: cache.__setitem__(k, v))
    monkeypatch.setattr(im, "RETRY_SECONDS", 0)
    im._match_misses.clear()
    return state


async def both(row):
    seq = await im.cascade(row, "full")
    token = im.parallel_cascade.set(True)
    try:
        par = await im.cascade(row, "full")
    finally:
        im.parallel_cascade.reset(token)
    return seq, par


def test_slow_higher_priority_success_wins(fake):
    """`songs` is slow but confident; `videos` answers first, also confident: songs must win."""
    fake["answers"] = {
        ("songs", "Song Artist"): (0.05, [mk("Song", "Artist", 200, "songA")]),
        ("videos", "Song Artist"): (0, [mk("Song", "Artist", 201, "vidB", "youtube")]),
    }
    seq, par = asyncio.run(both(song_row()))
    assert seq[0].match.video_id == par[0].match.video_id == "songA"
    assert seq == par
    assert fake["peak"] > 1  # the parallel run overlapped searches


def test_lower_priority_used_only_after_higher_ones_miss(fake):
    fake["answers"] = {
        ("songs", ISRC): (0.03, []),  # slowest, and a miss
        ("songs", "Song Artist"): (0.02, [mk("Song (Live)", "Artist", 260, "live")]),
        ("songs", "Song"): (0.01, [mk("Song (Karaoke)", "Party Tyme Karaoke", 200, "kar")]),
        ("videos", "Song Artist"): (0, [mk("Song", "Artist", 201, "vid", "youtube")]),
    }
    seq, par = asyncio.run(both(song_row()))
    assert par[0].match.video_id == "vid" and seq == par
    assert {t.video_id for t in par[0].alternatives} == {"live", "kar"}
    # soundcloud and youtube are never started once videos matched
    assert not any(k[0] in ("soundcloud", "youtube") for k in fake["started"])


def test_unreached_searches_are_cancelled(fake):
    fake["answers"] = {
        ("songs", ISRC): (0, [mk("Song", "Artist", 200, "isrcHit")]),
        ("videos", "Song Artist"): (1.0, []),
    }

    async def run():
        token = im.parallel_cascade.set(True)
        try:
            return await im.cascade(song_row(), "full")
        finally:
            im.parallel_cascade.reset(token)

    result, failed = asyncio.run(run())
    assert result.match.video_id == "isrcHit" and not failed
    assert ("videos", "Song Artist") in fake["cancelled"] and fake["inflight"] == 0


def test_failed_parallel_strategy_counts_as_failure(fake):
    fake["answers"] = {
        ("songs", ISRC): (0, yt.ExtractionError("boom")),
        ("songs", "Song Artist"): (0.02, [mk("Song", "Artist", 200, "songA")]),
    }
    seq, par = asyncio.run(both(song_row()))
    assert seq == par and par[0].match.video_id == "songA" and par[1] is True


def test_slots_full_falls_back_to_sequential(fake):
    calls = {"n": 0}

    def songs_answer():
        calls["n"] += 1
        if calls["n"] == 1:  # the pre-started call finds every slot taken
            return yt.SlotsFullError("YT Music song search failed", "too many YouTube calls in flight")
        return [mk("Song", "Artist", 200, "songA")]

    fake["answers"] = {
        ("songs", ISRC): (0.02, []),
        ("songs", "Song Artist"): (0, songs_answer),
    }

    async def run():
        token = im.parallel_cascade.set(True)
        try:
            return await im.cascade(song_row(), "full")
        finally:
            im.parallel_cascade.reset(token)

    result, failed = asyncio.run(run())
    assert result.match.video_id == "songA" and not failed
    assert calls["n"] == 2  # refused once, then run again in turn


def test_resolve_track_uses_parallel_mode(fake, monkeypatch):
    fake["answers"] = {("videos", "Song Artist"): (0, [mk("Song", "Artist", 200, "vid", "youtube")])}
    fake["answers"][("songs", ISRC)] = (0.02, [])

    async def source(track_id):
        return song_row()

    monkeypatch.setattr(im, "resolve_source", source)
    monkeypatch.setattr(im.cm, "pick_playable", lambda row, cands, threshold: cands[0])
    best = asyncio.run(im.resolve_track("itunes:1"))
    assert best.video_id == "vid" and fake["peak"] > 1
    assert im.parallel_cascade.get() is False  # reset after the call


def test_bulk_paths_stay_sequential(fake):
    """match_row as bulk imports and background matching call it: one search at a time."""
    fake["answers"] = {("videos", "Song Artist"): (0.01, [mk("Song", "Artist", 200, "vid", "youtube")])}
    result = asyncio.run(im.match_row(song_row()))
    assert result.match.video_id == "vid" and fake["peak"] == 1

    fake["peak"] = 0
    fake["started"].clear()
    asyncio.run(im.cascade(sm.CsvRow("Other", "Artist", None, 200, ISRC), "songs"))
    assert fake["peak"] == 1


def test_spotify_import_endpoint_stays_sequential(fake, login, client):
    login()
    fake["answers"] = {("videos", "Song Artist"): (0.01, [mk("Song", "Artist", 200, "vid", "youtube")])}
    csv = b"Track Name,Artist Name(s),Track Duration (ms),ISRC\nSong - Remastered,Artist,200000,USUG11904206\n"
    r = client.post("/api/import/spotify", files={"file": ("list.csv", csv, "text/csv")})
    assert r.status_code == 200 and r.json()["matches"][0]["match"]["videoId"] == "vid"
    assert fake["peak"] == 1
