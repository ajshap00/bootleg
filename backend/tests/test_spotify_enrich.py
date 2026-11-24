"""Imported Spotify tracks get artwork, album and album id from the catalog: paced, resumable, fill-only."""
import asyncio
import json

import pytest
from sqlmodel import Session

from app import db
from app import spotify_catalog as spc
from app import spotify_enrich as se
from app.models import TrackRow

A, B, C, D, E = ("A" * 21 + str(i) for i in range(5))


def put(tid: str, **fields) -> None:
    data = {"id": f"spotify:{tid}", "videoId": f"spotify:{tid}", "source": "spotify", "title": tid, "artist": "Artist",
            "artistId": None, "album": "Album", "albumId": None, "artworkUrl": None, "duration": 200.0, **fields}
    with Session(db.get_engine()) as session:
        session.merge(TrackRow(id=data["id"], data=json.dumps(data)))
        session.commit()


def stored(tid: str) -> dict:
    with Session(db.get_engine()) as session:
        return json.loads(session.get(TrackRow, f"spotify:{tid}").data)


def answer(tid: str, album_id: str = "alb1", album: str = "Album", images=True, answer_id: str | None = None,
           total: int = 12) -> dict:
    imgs = [{"url": f"https://i.scdn.co/image/{album_id}-64", "width": 64},
            {"url": f"https://i.scdn.co/image/{album_id}-640", "width": 640}] if images else []
    return {"id": answer_id or tid, "name": tid, "artists": [{"id": "sp1", "name": "Artist"}], "duration_ms": 1000,
            "album": {"id": album_id, "name": album, "images": imgs, "total_tracks": total}, "external_ids": {"isrc": "X"}}


@pytest.fixture
def spotify(client, monkeypatch):
    """Spotify configured with canned answers; returns the list of requested paths."""
    answers: dict[str, object] = {}
    calls: list[str] = []
    monkeypatch.setattr(spc, "enabled", lambda: True)

    async def get(path, params=None):
        calls.append(path)
        a = answers.get(path, {})
        if isinstance(a, Exception):
            raise a
        return a

    monkeypatch.setattr(spc, "_get", get)
    monkeypatch.setattr(se, "ENRICH_PAUSE", 0)
    return answers, calls


def test_fills_only_missing_fields_and_one_lookup_covers_an_album(spotify):
    answers, calls = spotify
    put(A)
    put(B)  # same album and artist name: filled from A's answer
    put(C, album="Other", albumId="MPREb_kept")  # an album id already set is kept
    put(D, artist="Someone Else")  # same album name, other artist: looked up on its own
    answers[f"tracks/{A}"] = answer(A, answer_id="Z" * 22)  # relinked answer: still stored on A
    answers[f"tracks/{C}"] = answer(C, album_id="alb3", album="Other")
    answers[f"tracks/{D}"] = answer(D, album_id="alb4")
    result = asyncio.run(se.enrich_pass())
    assert result.done and result.lookups == 3 and result.enriched == 4
    assert f"tracks/{B}" not in calls
    a = stored(A)
    assert a["artworkUrl"].startswith("/api/img?u=") and "alb1-640" in a["artworkUrl"]
    assert (a["albumId"], a["album"], a["id"], a["videoId"], a["source"]) == (
        "spotify:alb1", "Album", f"spotify:{A}", f"spotify:{A}", "spotify")
    assert stored(B)["albumId"] == "spotify:alb1" and stored(B)["artworkUrl"] == a["artworkUrl"]
    assert stored(C)["albumId"] == "MPREb_kept" and "alb3" in stored(C)["artworkUrl"]
    assert stored(D)["albumId"] == "spotify:alb4"
    assert asyncio.run(se.enrich_pass()).lookups == 0  # nothing left


def test_misses_are_remembered_and_errors_are_not(spotify):
    answers, calls = spotify
    put(A)  # Spotify does not know it
    put(B, album="No Art")  # album without artwork: album id only
    put(C, album="Flaky")
    answers[f"tracks/{B}"] = answer(B, album_id="alb2", album="No Art", images=False)
    answers[f"tracks/{C}"] = spc.SpotifyError("Spotify tracks/x answered 502")
    first = asyncio.run(se.enrich_pass())
    assert first.errors == 1 and not first.failed and first.done
    assert stored(B)["albumId"] == "spotify:alb2" and stored(B)["artworkUrl"] is None
    calls.clear()
    answers[f"tracks/{C}"] = answer(C, album_id="alb3", album="Flaky")
    second = asyncio.run(se.enrich_pass())
    assert calls == [f"tracks/{C}"] and second.enriched == 1  # the misses are not asked again


def test_errors_in_a_row_end_the_pass_and_the_runner_resumes(spotify, monkeypatch):
    answers, calls = spotify
    for tid in (A, B, C, D):
        put(tid, album=tid)
        answers[f"tracks/{tid}"] = spc.SpotifyError("Spotify rate limit: paused")
    first = asyncio.run(se.enrich_pass())
    assert first.failed and first.lookups == se.MAX_ERRORS and first.enriched == 0
    for tid in (A, B, C, D):
        answers[f"tracks/{tid}"] = answer(tid, album_id=f"alb{tid[-1]}", album=tid)
    monkeypatch.setattr(se, "ERROR_BACKOFF", 0.01)
    assert asyncio.run(asyncio.wait_for(se._run(0, asyncio.Event()), 5)) == 4


def test_scheduling_is_single_flight_and_off_without_spotify(monkeypatch):
    started: list[float] = []

    async def fake_run(delay, wake):
        started.append(delay)
        await wake.wait()
        return 0

    monkeypatch.setattr(se, "_run", fake_run)
    monkeypatch.setattr(se, "_task", None)

    async def go():
        se.schedule_enrich(120)  # Spotify not configured (tests): nothing starts
        assert se._task is None
        monkeypatch.setattr(spc, "enabled", lambda: True)
        se.schedule_enrich(120)
        await asyncio.sleep(0)
        se.schedule_enrich()  # an import while the startup run waits: wakes it
        await asyncio.wait_for(se._task, 1)

    asyncio.run(go())
    assert started == [120]


def test_a_single_does_not_paint_the_album_of_the_same_name(spotify):
    answers, calls = spotify
    put(A, album="Title Track")
    put(B, album="Title Track")  # on the album, not the single
    answers[f"tracks/{A}"] = answer(A, album_id="single", album="Title Track", total=1)
    answers[f"tracks/{B}"] = answer(B, album_id="lp", album="Title Track")
    asyncio.run(se.enrich_pass())
    assert (stored(A)["albumId"], stored(B)["albumId"]) == ("spotify:single", "spotify:lp")


def test_history_shows_the_artwork_and_a_stale_client_copy_keeps_it(spotify, login, client, monkeypatch):
    from test_spotify_history import ext, upload

    answers, _ = spotify
    monkeypatch.setattr(se, "schedule_enrich", lambda *a: None)  # the pass below runs it instead
    login()
    assert upload(client, ("a.json", [ext("Song", "Artist", uri=f"spotify:track:{A}")])).status_code == 200
    answers[f"tracks/{A}"] = answer(A)
    asyncio.run(se.enrich_pass())
    entry = client.get("/api/history").json()[0]["track"]
    assert entry["id"] == f"spotify:{A}" and "alb1-640" in entry["artworkUrl"] and entry["albumId"] == "spotify:alb1"
    stale = {**entry, "artworkUrl": None, "albumId": None}  # a copy the client held from before
    assert client.post("/api/history", json={"track": stale}).status_code == 200
    assert "alb1-640" in stored(A)["artworkUrl"] and stored(A)["albumId"] == "spotify:alb1"
