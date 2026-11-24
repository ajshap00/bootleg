"""Imported Spotify tracks get artwork, album and album id from the catalog: paced, resumable, fill-only."""
import asyncio
import json

import pytest
from sqlmodel import Session

from app import db
from app import spotify_catalog as spc
from app import schemas as s
from app import spotify_enrich as se
from app.models import TrackRow

A, B, C, D, E = ("A" * 21 + str(i) for i in range(5))


def put(tid: str, **fields) -> None:
    data = {"id": f"spotify:{tid}", "videoId": f"spotify:{tid}", "source": "spotify", "title": tid, "artist": "Artist",
            "artistId": None, "album": "Album", "albumId": None, "artworkUrl": None, "duration": 200.0, **fields}
    data.setdefault("originalTitle", data["title"])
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
    monkeypatch.setattr(se, "YT_FALLBACK", False)
    no_pause(monkeypatch)
    return answers, calls


def no_pause(monkeypatch) -> None:
    for name, value in (("_paused_until", 0.0), ("_background_paused_until", 0.0), ("_last_user_call", -1e9),
                        ("_pause_loaded", True)):
        monkeypatch.setattr(spc, name, value)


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


# ---------------------------------------------------------------- gentle Spotify


def test_a_rate_limit_stops_the_pass_at_once(spotify):
    answers, calls = spotify
    for tid in (A, B, C):
        put(tid, album=tid)
    answers[f"tracks/{A}"] = spc.SpotifyPaused("Spotify tracks/x answered 429")
    result = asyncio.run(se.enrich_pass())
    assert result.paused and not result.done and calls == [f"tracks/{A}"]


def test_the_daily_quota_stops_the_pass_and_survives_a_restart(spotify, monkeypatch):
    answers, calls = spotify
    monkeypatch.setattr(se, "DAILY_CAP", 2)
    for tid in (A, B, C):
        put(tid, album=tid)
        answers[f"tracks/{tid}"] = answer(tid, album_id=f"alb{tid[-1]}", album=tid)
    result = asyncio.run(se.enrich_pass())
    assert result.paused and len(calls) == 2
    assert asyncio.run(se.enrich_pass()).lookups == 0  # the count is stored, not in memory
    assert asyncio.run(se.spotify_wait()) > 0


def test_visible_tracks_go_first(spotify, client, make_user):
    """In a playlist or liked first, then recent live plays (newest first), then the most played imports."""
    from datetime import datetime, timedelta, timezone

    from sqlmodel import select

    from app.models import HistoryRow, Like, Playlist, PlaylistEntry, User

    _answers, calls = spotify
    for tid in (A, B, C, D, E):
        put(tid, album=tid)
    make_user("alice")
    now = datetime.now(timezone.utc)
    with Session(db.get_engine()) as session:
        user = session.exec(select(User)).one()
        pl = Playlist(user_id=user.id, name="P")
        session.add(pl)
        session.flush()
        session.add(PlaylistEntry(playlist_id=pl.id, track_id=f"spotify:{E}"))
        session.add(Like(user_id=user.id, track_id=f"spotify:{D}"))
        for n in range(5):  # most played import
            session.add(HistoryRow(user_id=user.id, track_id=f"spotify:{A}", played_at=now - timedelta(days=400 + n),
                                   source="spotify_import"))
        session.add(HistoryRow(user_id=user.id, track_id=f"spotify:{B}", played_at=now - timedelta(days=2)))
        session.add(HistoryRow(user_id=user.id, track_id=f"spotify:{C}", played_at=now - timedelta(days=1)))
        session.commit()
    asyncio.run(se.enrich_pass())
    order = [c.split("/")[1] for c in calls]
    assert set(order[:2]) == {D, E} and order[2:] == [C, B, A]


def _spotify_client(monkeypatch, handler):
    import dataclasses

    import httpx

    monkeypatch.setattr(spc, "settings", dataclasses.replace(spc.settings, spotify_client_id="id", spotify_client_secret="sec"))
    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "_token", {"value": "tok", "expires": float("inf")})
    no_pause(monkeypatch)

    def state():
        return {"loop": None, "http": httpx.AsyncClient(transport=httpx.MockTransport(handler)),
                "sem": asyncio.Semaphore(4), "lock": asyncio.Lock()}

    monkeypatch.setattr(spc, "_loop_state", state)


def test_a_long_retry_after_is_kept_across_a_restart(client, monkeypatch, caplog):
    import httpx

    seen = []

    def handler(request):
        seen.append(request.url.path)
        return httpx.Response(429, headers={"Retry-After": "76923"})

    _spotify_client(monkeypatch, handler)
    with pytest.raises(spc.SpotifyPaused), caplog.at_level("WARNING"):
        asyncio.run(spc._get("tracks/x"))
    assert "76923" in caplog.text
    no_pause(monkeypatch)  # a restart: nothing in memory
    monkeypatch.setattr(spc, "_pause_loaded", False)
    with pytest.raises(spc.SpotifyPaused):
        asyncio.run(spc._get("tracks/y"))
    assert seen == ["/v1/tracks/x"] and 76000 < spc.paused_for() <= 76923


def test_background_calls_yield_to_users_and_never_retry(client, monkeypatch):
    import httpx

    seen = []

    def handler(request):
        seen.append(request.url.path)
        return httpx.Response(429, headers={"Retry-After": "1"}) if "bg" in request.url.path else httpx.Response(200, json={})

    _spotify_client(monkeypatch, handler)

    async def go():
        await spc._get("user")
        with spc.background(), pytest.raises(spc.SpotifyPaused):
            await spc._get("bg-skipped")  # a user request just ran
        monkeypatch.setattr(spc, "_last_user_call", -1e9)
        with spc.background(), pytest.raises(spc.SpotifyPaused):
            await spc._get("bg")  # a short Retry-After is not retried in the background
        assert spc.limited_for() >= spc.BACKGROUND_MIN_PAUSE - 5 and spc.paused_for() == 0
        await spc._get("user2")  # users are not held back by it

    asyncio.run(go())
    assert seen == ["/v1/user", "/v1/bg", "/v1/user2"]


# ---------------------------------------------------------------- YouTube Music fallback


def song(vid: str, title: str, artist: str = "Artist", album: str | None = None, duration: float = 200):
    return s.Track(id=vid, video_id=vid, source="ytmusic", title=title, original_title=title, artist=artist,
                   album=album, duration=duration, artwork_url=f"/api/img?u=https%3A%2F%2Flh3.googleusercontent.com%2F{vid}")


@pytest.fixture
def yt_songs(client, monkeypatch):
    """YouTube Music songs search with canned answers per query; returns (answers, queries)."""
    from app import youtube_service as yt

    answers: dict[str, object] = {}
    queries: list[str] = []

    async def search_songs(q):
        queries.append(q)
        a = answers.get(q, [])
        if isinstance(a, Exception):
            raise a
        return a

    monkeypatch.setattr(yt, "search_songs", search_songs)
    monkeypatch.setattr(se, "YT_PAUSE", 0)
    from app.routers import imports

    monkeypatch.setattr(imports, "RETRY_SECONDS", 0)
    no_pause(monkeypatch)
    return answers, queries


def test_youtube_fills_artwork_only_from_confident_matches(yt_songs):
    from app.routers import imports

    answers, queries = yt_songs
    put(A, title="Pull Up", artist="Rich Homie Quan", album="Pull Up")
    put(B, title="Other Song", artist="Rich Homie Quan", album="Pull Up")  # album mate: same art, no search
    put(C, title="Nowhere", artist="Nobody", album="X")  # no match: remembered
    put(D, title="Kept", artist="Artist", artworkUrl="/api/img?u=kept")  # has art: untouched
    answers["Pull Up Rich Homie Quan"] = [song("vidPull", "Pull Up", "Rich Homie Quan", album="Pull Up")]
    answers["Nowhere Nobody"] = [song("vidWrong", "Totally Different", "Someone")]
    result = asyncio.run(se.yt_pass(until_spotify=False))
    assert result.done and result.enriched == 2
    a = stored(A)
    assert "vidPull" in a["artworkUrl"] and (a["id"], a["videoId"], a["source"], a["albumId"]) == (
        f"spotify:{A}", f"spotify:{A}", "spotify", None)
    assert stored(B)["artworkUrl"] == a["artworkUrl"]
    assert stored(C)["artworkUrl"] is None and stored(D)["artworkUrl"] == "/api/img?u=kept"
    assert "Other Song Rich Homie Quan" not in queries
    queries.clear()
    assert asyncio.run(se.yt_pass(until_spotify=False)).lookups == 0 and queries == []  # miss remembered
    # The confident match is cached where a play looks for it.
    row = asyncio.run(se._yt_row(f"spotify:{A}"))
    assert asyncio.run(imports.cached_match(row)).match.video_id == "vidPull"


def test_youtube_failures_are_not_remembered_and_end_the_pass(yt_songs):
    from app import youtube_service as yt

    answers, _ = yt_songs
    for tid in (A, B, C, D):
        put(tid, title=f"Song {tid[-1]}", album=tid)
        answers[f"Song {tid[-1]} Artist"] = yt.ExtractionError("throttled")
    result = asyncio.run(se.yt_pass(until_spotify=False))
    assert result.failed and result.lookups == se.MAX_ERRORS
    answers[f"Song {A[-1]} Artist"] = [song("vidA", f"Song {A[-1]}")]
    assert asyncio.run(se.yt_pass(until_spotify=False, max_lookups=1)).enriched == 1


def test_runner_uses_youtube_while_spotify_is_paused(spotify, yt_songs, monkeypatch):
    answers, calls = spotify
    yt_answers, _ = yt_songs
    monkeypatch.setattr(se, "YT_FALLBACK", True)
    monkeypatch.setattr(spc, "_paused_until", __import__("time").monotonic() + 3600)
    put(A, title="Song A", album="LP A")
    yt_answers["Song A Artist"] = [song("vidA", "Song A")]
    task_wait = asyncio.run(asyncio.wait_for(_run_until_idle(), 5))
    assert task_wait == 1 and calls == [] and "vidA" in stored(A)["artworkUrl"]


async def _run_until_idle() -> int:
    task = asyncio.create_task(se._run(0, asyncio.Event()))
    for _ in range(200):
        await asyncio.sleep(0.01)
        if stored(A)["artworkUrl"]:
            break
    task.cancel()
    return 1 if stored(A)["artworkUrl"] else 0


# ---------------------------------------------------------------- free artwork from plays


def test_a_play_fills_missing_artwork_from_its_match(login, client, monkeypatch):
    from app import spotify_match as sm
    from app.routers import imports

    login()
    put(A, title="Song")
    put(B, title="Song", artworkUrl="/api/img?u=mine")

    async def source(track_id):
        return sm.CsvRow("Song", "Artist", None, 200)

    async def cascade(r, mode):
        return imports.MatchResult(song("vidS", "Song"), 0.95, []), False

    monkeypatch.setattr(imports, "resolve_source", source)
    monkeypatch.setattr(imports, "cascade", cascade)
    monkeypatch.setattr(imports, "PREPARE_ON_RESOLVE", False)
    assert client.get(f"/api/resolve/spotify:{A}").json()["videoId"] == "vidS"
    assert client.get(f"/api/resolve/spotify:{B}").status_code == 200
    a = stored(A)
    assert "vidS" in a["artworkUrl"] and (a["id"], a["videoId"], a["source"]) == (f"spotify:{A}", f"spotify:{A}", "spotify")
    assert stored(B)["artworkUrl"] == "/api/img?u=mine"


def test_resolve_says_spotify_is_paused_with_503(login, client, monkeypatch):
    login()

    async def paused(_track_id):
        raise spc.SpotifyPaused("Spotify rate limit: paused")

    monkeypatch.setattr(spc, "track", paused)
    r = client.get(f"/api/resolve/spotify:{'Q' * 22}")
    assert r.status_code == 503 and r.json()["error"] == "spotify_paused"
