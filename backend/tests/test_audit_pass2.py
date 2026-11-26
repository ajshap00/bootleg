"""Second-pass audit fixes: mixtape validation, Connect SSE, Spotify history replace, upload reaper,
artist pictures."""
import asyncio
import dataclasses
import os
import time
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, select

from app import schemas as s
from app import spotify_history as sh
from app import youtube_service
from app.db import get_engine
from app.errors import ApiError
from app.models import HistoryRow
from app.routers import artist_images, mixtape
from app.routers import connect as connect_router
from app.routers import track_overrides as tor
from app.youtube_service import ExtractionError


# ---------------------------------------------------------------- mixtape

@pytest.fixture()
def tape(login, client, monkeypatch):
    login()

    async def fake_info(video_id):
        return s.VideoInfo(video_id=video_id, title="Tape", channel="C", duration=600, description="")

    monkeypatch.setattr(youtube_service, "video_info", fake_info)
    mixtape.info_cache.clear()
    return client


def _put(client, entries, raw: str | None = None):
    if raw is not None:
        return client.put("/api/mixtape/vid12345678", content=raw, headers={"content-type": "application/json"})
    return client.put("/api/mixtape/vid12345678", json={"entries": entries})


def test_mixtape_rejects_non_finite_start_and_saves_nothing(tape):
    r = _put(tape, None, '{"entries": [{"title": "A", "start": 0}, {"title": "B", "start": 1e999}]}')
    assert r.status_code == 422
    assert tape.get("/api/mixtape/vid12345678").json()["source"] == "none"  # nothing stored


def test_mixtape_starts_in_one_second_would_share_a_track_id(tape):
    r = _put(tape, [{"title": "A", "start": 10.2}, {"title": "B", "start": 10.7}])
    assert r.status_code == 422 and "second" in r.json()["message"]
    ok = _put(tape, [{"title": "A", "start": 10.2}, {"title": "B", "start": 11.1}])
    assert ok.status_code == 200 and [t["id"] for t in ok.json()["tracks"]] == ["vid12345678@10", "vid12345678@11"]


def test_mixtape_start_past_the_video_end_is_rejected(tape):
    r = _put(tape, [{"title": "A", "start": 0}, {"title": "B", "start": 600}])
    assert r.status_code == 422 and "end of the video" in r.json()["message"]
    assert tape.get("/api/mixtape/vid12345678").json()["source"] == "none"


def test_mixtape_huge_start_or_title_is_422_not_500(tape, monkeypatch):
    async def unknown_length(video_id):
        return s.VideoInfo(video_id=video_id, title="Tape", channel="C", duration=0, description="")

    monkeypatch.setattr(youtube_service, "video_info", unknown_length)
    mixtape.info_cache.clear()
    assert _put(tape, [{"title": "A", "start": 0}, {"title": "B", "start": 1e300}]).status_code == 422
    r = _put(tape, [{"title": "A", "start": 0}, {"title": "B" * 2000, "start": 5}])  # too long for a Track
    assert r.status_code == 422
    assert tape.get("/api/mixtape/vid12345678").json()["source"] == "none"


def test_lyrics_duration_must_be_finite(login, client):
    login()
    for bad in ("inf", "nan", "-1", "1e999"):
        assert client.get(f"/api/lyrics?title=a&artist=b&duration={bad}").status_code == 422


def test_spotify_history_non_finite_ms_counts_as_other():
    rows = [{"ts": "2026-01-01T00:00:00Z", "ms_played": v, "master_metadata_track_name": "A",
             "master_metadata_album_artist_name": "X"} for v in (float("nan"), float("inf"), 200_000)]
    parsed = sh.Parsed([])
    sh.parse_rows(rows, parsed)
    assert len(parsed.plays) == 1 and parsed.other == 2


def test_unreadable_saved_tracklist_is_ignored(tape):
    from app.models import MixtapeOverride

    with Session(get_engine()) as session:
        session.add(MixtapeOverride(video_id="vid12345678", entries='[{"title": "A", "start": Infinity}]'))
        session.commit()
    r = tape.get("/api/mixtape/vid12345678")
    assert r.status_code == 200 and r.json()["source"] == "none"


def test_parsed_tracklists_need_whole_second_steps():
    from app import mixtape_parse as mp

    assert mp.chapters_to_entries([("A", 10.2), ("B", 10.7)]) == []
    assert len(mp.chapters_to_entries([("A", 10.2), ("B", 11.0)])) == 2


# ---------------------------------------------------------------- Connect

def test_sse_never_writes_nan():
    with pytest.raises(ValueError):
        connect_router._sse("state", {"position": float("nan")})


def test_connect_state_rejects_nan_position(login, client):
    login()
    body = '{"deviceId": "pc-device-0001", "seq": 1, "position": NaN}'
    r = client.put("/api/connect/state", content=body, headers={"content-type": "application/json"})
    assert r.status_code == 422


# ---------------------------------------------------------------- Spotify history

def test_extended_play_colliding_with_the_short_play_it_replaces_is_kept(login, client):
    """Same (user, track, time) under both markers: the delete of the Account-data row must come
    first in the same transaction, or the Extended insert is ignored and the play is lost."""
    login()
    at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=3)

    def play(marker):
        return sh.Play(played_at=at, track_id="spotify:h:0123456789abcdef", title="A", artist="X",
                       album=None, seconds=200.0, marker=marker)

    assert sh.store(1, sh.Parsed([play(sh.SHORT)])).plays_imported == 1
    rep = sh.store(1, sh.Parsed([play(sh.EXTENDED)]))
    assert rep.plays_imported == 1
    with Session(get_engine()) as session:
        markers = session.exec(select(HistoryRow.source).where(HistoryRow.user_id == 1)).all()
    assert markers == [sh.EXTENDED]


def test_failed_extended_import_keeps_the_short_plays(login, client, monkeypatch):
    login()
    at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=3)
    short = sh.Play(played_at=at, track_id="spotify:h:aaaaaaaaaaaaaaaa", title="A", artist="X", album=None,
                    seconds=200.0, marker=sh.SHORT)
    sh.store(1, sh.Parsed([short]))
    real_count = sh._count
    calls = []

    def failing_count(session, user_id, stream, *markers):
        calls.append(1)
        if len(calls) == 3:  # after the delete and inserts (two counts before them), before the commit
            raise RuntimeError("disk full")
        return real_count(session, user_id, stream, *markers)

    monkeypatch.setattr(sh, "_count", failing_count)
    ext = dataclasses.replace(short, track_id="spotify:track:1234567890abcdefABCDEF", marker=sh.EXTENDED,
                              played_at=at + timedelta(seconds=10))
    with pytest.raises(RuntimeError):
        sh.store(1, sh.Parsed([ext]))
    with Session(get_engine()) as session:
        markers = session.exec(select(HistoryRow.source).where(HistoryRow.user_id == 1)).all()
    assert markers == [sh.SHORT]


# ---------------------------------------------------------------- upload reaper

def test_reaper_keeps_uploads_for_a_day_and_skips_a_database_outside_the_data_dir(login, client, monkeypatch, tmp_path):
    # A data folder of its own, set before any file exists: the app's reaper task sees only it.
    data = tmp_path / "data"
    inside = dataclasses.replace(tor.settings, data_dir=data, db_url=f"sqlite:///{data / 'bootleg.db'}")
    outside = dataclasses.replace(inside, db_url=f"sqlite:///{tmp_path / 'elsewhere.db'}")
    monkeypatch.setattr(tor, "settings", outside)
    covers = inside.covers_dir
    covers.mkdir(parents=True)
    hours_old, days_old = covers / "art-0000000000000001.png", covers / "art-0000000000000002.png"
    for p, age in ((hours_old, 6 * 3600), (days_old, 2 * 86400)):
        p.write_bytes(b"x")
        os.utime(p, (time.time() - age, time.time() - age))
    assert tor.reap_uploads() == 0 and days_old.exists()
    monkeypatch.setattr(tor, "settings", inside)
    assert tor.reap_uploads() == 1
    assert hours_old.exists() and not days_old.exists()


# ---------------------------------------------------------------- artist pictures

A1, A2, A3 = "UCaaaaaaaaaaaaaaaaaaaaaa", "UCbbbbbbbbbbbbbbbbbbbbbb", "UCcccccccccccccccccccccc"


@pytest.fixture()
def artists(login, client, monkeypatch):
    login()
    calls = []

    def lookup(browse_id):
        calls.append(browse_id)
        if browse_id == A2:
            raise ApiError(404, "not an artist page")
        if browse_id == A3:
            raise ExtractionError("boom")
        return {"name": "N", "thumbnails": [{"url": f"https://lh3.googleusercontent.com/{browse_id}=w60-h60", "width": 60}]}, False

    monkeypatch.setattr(youtube_service, "_artist_or_channel_blocking", lookup)
    artist_images.catalog.artist_cache.clear()
    artist_images.catalog.last_artist_pages.clear()
    return calls


def test_artist_images_fetch_once_then_cache(client, artists):
    r = client.get(f"/api/artist-images?ids={A1},{A2},{A3},custom:x")
    assert r.status_code == 200
    images = r.json()["images"]
    assert images[A1].startswith("/api/img?u=") and "w544-h544" in images[A1]
    assert images[A2] is None and images[A3] is None and images["custom:x"] is None
    assert sorted(artists) == sorted([A1, A2, A3])
    artists.clear()
    again = client.get(f"/api/artist-images?ids={A1},{A2},{A3}").json()["images"]
    assert again[A1] == images[A1] and again[A2] is None
    assert artists == [A3]  # hit and miss cached; a failed lookup is retried


def test_artist_images_use_cached_artist_pages(client, artists):
    page = s.ArtistPage(browse_id=A1, name="N", artwork_url="/api/img?u=https%3A%2F%2Flh3.googleusercontent.com%2Fp")
    artist_images.catalog.last_artist_pages[A1] = page
    assert client.get(f"/api/artist-images?ids={A1}").json()["images"][A1] == page.artwork_url
    assert artists == []


def test_artist_images_limits_and_auth(client, artists):
    ids = ",".join(f"UC{i:022d}" for i in range(41))
    assert client.get(f"/api/artist-images?ids={ids}").status_code == 422
    client.post("/api/auth/logout")
    assert client.get(f"/api/artist-images?ids={A1}").status_code == 401


def test_artist_images_miss_expires_after_a_day(client, artists):
    client.get(f"/api/artist-images?ids={A2}")
    from app.external_cache import write_cache

    write_cache(artist_images.KEY + A2, {"v": None, "at": time.time() - 2 * 86400})
    artists.clear()
    client.get(f"/api/artist-images?ids={A2}")
    assert artists == [A2]


def test_artist_images_lookups_are_bounded(login, client, monkeypatch):
    login()
    running, peak = 0, 0

    async def slow(browse_id):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.02)
        running -= 1
        return None

    monkeypatch.setattr(artist_images, "_fetch", slow)
    ids = ",".join(f"UC{i:022d}" for i in range(12))
    assert client.get(f"/api/artist-images?ids={ids}").status_code == 200
    assert peak <= artist_images.FETCH_CONCURRENCY


def test_artist_images_spotify_ids_map_to_the_youtube_artist(client, artists, monkeypatch):
    from app import spotify_search as ss

    spotify_id = "spotify:0123456789abcdefABCDEF"

    async def yt_artist(browse_id):
        return A1 if browse_id == spotify_id else None

    monkeypatch.setattr(ss, "youtube_artist_id", yt_artist)
    images = client.get(f"/api/artist-images?ids={spotify_id}").json()["images"]
    assert "w544-h544" in images[spotify_id] and artists == [A1]
