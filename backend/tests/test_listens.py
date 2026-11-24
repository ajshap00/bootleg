"""Streams vs skips: the stream rule, live play updates by play id, re-imports that add skips, and
the "what you actually love" ranking."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlmodel import Session, select

from app import db
from app import stats_agg as sa
from app.listens import is_stream, spotify_end_reason
from app.models import HistoryRow
from conftest import track
from test_spotify_history import ext, short, upload
from test_stats import get, put_tracks, uid

NOW = datetime.now(timezone.utc).replace(microsecond=0)


def rows(user: str = "alice") -> list[HistoryRow]:
    with Session(db.get_engine()) as session:
        return list(session.exec(select(HistoryRow).where(HistoryRow.user_id == uid(user)).order_by(HistoryRow.id)))


def post(client, t: dict, **body):
    r = client.post("/api/history", json={"track": t, **body})
    assert r.status_code == 200, r.text


def add(t: dict, *, seconds: float, reason: str | None, at: datetime | None = None, n: int = 1, stream: bool | None = None) -> None:
    with Session(db.get_engine()) as session:
        for i in range(n):
            session.add(HistoryRow(
                user_id=uid(), track_id=t["id"], played_at=(at or NOW - timedelta(hours=1)) - timedelta(minutes=i),
                seconds=seconds, end_reason=reason, source="spotify_import" if reason is None else None, stream=is_stream(seconds, t["duration"]) if stream is None else stream,
            ))
        session.commit()


# ---------------------------------------------------------------- the rule


def test_stream_rule():
    assert is_stream(30, 200) and not is_stream(29.9, 200)
    assert is_stream(20, 40) and not is_stream(19, 40)  # under a minute: half of it
    assert not is_stream(10, 0) and is_stream(30, None)
    assert spotify_end_reason("trackdone", False) == "finished"
    assert spotify_end_reason("fwdbtn", False) == "skipped" and spotify_end_reason("endplay", True) == "skipped"
    assert spotify_end_reason("logout", False) == "stopped" and spotify_end_reason(None, None) is None


# ---------------------------------------------------------------- live plays


def test_live_play_updates_one_row_and_skips_never_count(login, client):
    login()
    a = track("a1111111111", title="Kept", artist="X", duration=200)
    b = track("b2222222222", title="Skipped", artist="Y", duration=200)
    # Posted when it became a stream, then at its end; replays and a late checkpoint change nothing.
    post(client, a, playId="p1", seconds=30)
    post(client, a, playId="p1", seconds=190, endReason="finished")
    post(client, a, playId="p1", seconds=31, endReason="stopped")  # out of order: never moves back
    post(client, a, playId="p1", seconds=31)
    # Queued up, skipped after 4 s: a skip row, not a stream.
    post(client, b, playId="p2", seconds=4, endReason="skipped")
    # An older client: posted once, after 30 s, no play id.
    post(client, a, position=31)
    got = [(r.play_id, r.seconds, r.stream, r.end_reason) for r in rows()]
    assert got == [("p1", 190, True, "finished"), ("p2", 4, False, "skipped"), (None, None, None, None)]

    over = get(client, "/api/stats/overview", days=7)
    assert over["totals"]["streams"] == 2 and [t["track"]["title"] for t in over["tracks"]] == ["Kept"]
    # 190 s listened + the old client's play at the track's full length.
    assert over["totals"]["seconds"] == 390
    assert sum(p["streams"] for p in over["timeline"]["points"]) == 2
    assert [h["track"]["title"] for h in get(client, "/api/history")] == ["Kept", "Kept"]
    # A skip-only artist is not a played artist.
    assert client.get("/api/stats/artist/name:x").status_code == 200
    assert client.get("/api/stats/artist/name:y").status_code == 404


def test_live_play_validation(login, client):
    login()
    a = track("a1111111111", duration=200)
    for bad in ({"playId": "x" * 65}, {"playId": "a b"}, {"playId": "p", "seconds": -1},
                {"playId": "p", "seconds": 90_000}, {"playId": "p", "endReason": "paused"}):
        assert client.post("/api/history", json={"track": a, **bad}).status_code == 422, bad
    # A play id belongs to its user: another user's same id is a separate play.
    post(client, a, playId="same", seconds=40, endReason="finished")
    client.post("/api/auth/logout")
    login("bob")
    post(client, a, playId="same", seconds=5, endReason="skipped")
    assert [(r.seconds, r.end_reason) for r in rows("bob")] == [(5, "skipped")]
    assert [(r.seconds, r.end_reason) for r in rows("alice")] == [(40, "finished")]


def test_short_track_counts_at_half(login, client):
    login()
    t = track("s1111111111", title="Interlude", artist="X", duration=40)
    post(client, t, playId="i1", seconds=21, endReason="skipped")
    post(client, t, playId="i2", seconds=12, endReason="skipped")
    assert get(client, "/api/stats/overview", days=7)["totals"]["streams"] == 1


# ---------------------------------------------------------------- Spotify re-import


def test_reimport_adds_only_skips_and_fills_reasons(login, client):
    login()
    t0 = NOW - timedelta(days=2)
    full = [ext("Song", "Artist", at=t0 - timedelta(minutes=i), reason_end="trackdone") for i in range(3)]
    early = ext("Song", "Artist", ms=60_000, at=t0 - timedelta(minutes=10), reason_end="fwdbtn", skipped=True)
    skips = [ext("Song", "Artist", ms=3_000, at=t0 - timedelta(minutes=20 + i), reason_end="fwdbtn") for i in range(2)]
    stopped = ext("Song", "Artist", ms=2_000, at=t0 - timedelta(minutes=30), reason_end="endplay")
    neutral = ext("Song", "Artist", ms=15_000, at=t0 - timedelta(minutes=40), reason_end="fwdbtn")  # 10-30 s: dropped
    plays = [*full, early, *skips, stopped, neutral]

    # What an older version stored: streams only, no reasons.
    first = upload(client, ("Streaming_History_Audio_2024.json", plays)).json()
    assert first["playsImported"] == 4 and first["skipsAdded"] == 2 and first["playsSkippedShort"] == 2
    with Session(db.get_engine()) as session:
        for r in session.exec(select(HistoryRow)).all():
            if r.stream is False:
                session.delete(r)
            else:
                r.end_reason, r.stream = None, None
                session.add(r)
        session.commit()

    again = upload(client, ("Streaming_History_Audio_2024.json", plays)).json()
    assert again["playsImported"] == 0 and again["skipsAdded"] == 2 and again["duplicates"] == 4
    got = sorted((r.seconds, r.end_reason, r.stream) for r in rows())
    assert got == [(3, "skipped", False), (3, "skipped", False), (60, "skipped", None), *[(200, "finished", None)] * 3]
    assert get(client, "/api/stats/overview", days=7)["totals"]["streams"] == 4

    third = upload(client, ("Streaming_History_Audio_2024.json", plays)).json()
    assert third["playsImported"] == 0 and third["skipsAdded"] == 0 and len(rows()) == 6


def test_account_data_short_plays_are_dropped(login, client):
    login()
    rep = upload(client, ("StreamingHistory_music_0.json", [short("A", "B"), short("A", "B", ms=4000, at=NOW - timedelta(hours=5))])).json()
    assert rep["playsImported"] == 1 and rep["skipsAdded"] == 0 and rep["playsSkippedShort"] == 1  # no reason: not a known skip
    assert [r.stream for r in rows()] == [True]


# ---------------------------------------------------------------- loved / skipped


def test_love_rank_early_skips_only_and_min_sample():
    songs = {
        "fav": sa.Outcomes(streams=40, early_skips=0),
        "loud": sa.Outcomes(streams=45, early_skips=2),  # more streams, a couple of early skips: still first
        "big": sa.Outcomes(streams=50, early_skips=30),  # most streams, but skipped early a lot
        "small": sa.Outcomes(streams=3, early_skips=0),
        "once": sa.Outcomes(streams=1, early_skips=0),  # under the minimum
        "hated": sa.Outcomes(streams=1, early_skips=6),
    }
    loved, skipped = sa.love_rank(songs, 10)
    assert [k for k, _o in loved] == ["loud", "fav", "big", "small"]
    assert [k for k, _o in skipped] == ["big", "hated"]  # "loud" has 2 early skips: under the minimum
    assert songs["hated"].early_skip_rate == 6 / 7


def test_love_endpoint_merges_sources_and_ignores_late_leaves(login, client):
    login()
    yt = track("y1111111111", title="Fav", artist="Band", duration=200)
    sp = track("spotify:fav", title="Fav (feat. Guest)", artist="Band", source="spotify", id="spotify:fav", duration=200)
    skip = track("k1111111111", title="Nope", artist="Band", duration=200)
    one = track("o1111111111", title="Once", artist="Band", duration=200)
    put_tracks(yt, sp, skip, one)
    add(yt, seconds=200, reason="finished", n=3)
    add(yt, seconds=120, reason="skipped")  # left during a weak last verse: a stream, never a skip
    add(sp, seconds=199, reason=None, n=4, at=NOW - timedelta(days=1))  # imported before reasons
    add(sp, seconds=4, reason="skipped", at=NOW - timedelta(days=1, hours=1))  # early skip
    add(skip, seconds=3, reason="skipped", n=5)
    add(skip, seconds=15, reason="skipped", n=4)  # 10-30 s: neutral
    add(skip, seconds=200, reason="finished")
    add(one, seconds=200, reason="finished")
    out = get(client, "/api/stats/love", days=7)
    loved = [(x["track"]["title"], x["streams"], x["earlySkips"]) for x in out["loved"]]
    assert loved == [("Fav", 8, 1)]  # Spotify and YT plays of one song merge; "Once" and "Nope" are under 3 streams
    assert out["loved"][0]["track"]["id"] == yt["id"] and out["loved"][0]["earlySkipRate"] == round(1 / 9, 4)
    assert [(x["track"]["title"], x["earlySkips"]) for x in out["skipped"]] == [("Nope", 5)]
    assert get(client, "/api/stats/love", days=7, limit=1)["loved"][0]["rank"] == 1
    assert client.get("/api/stats/love", params={"limit": 0}).status_code == 422


def test_resumed_play_continues_its_row_or_counts_at_its_end(login, client):
    login()
    a = track("a1111111111", title="Long", artist="X", duration=300)
    # Same device: closed at 20 s ("stopped"), reopened and continued under the same play id.
    post(client, a, playId="r1", seconds=20, endReason="stopped")
    post(client, a, playId="r1", seconds=35)
    post(client, a, playId="r1", seconds=150, endReason="finished")
    # Connect hand-over at 4:40: a new play, 20 s heard here, to the end: counts.
    post(client, a, playId="h1", seconds=20, endReason="finished", resumed=True)
    # Begun past the threshold but skipped before 30 s: not a stream.
    post(client, a, playId="h2", seconds=10, endReason="skipped", resumed=True)
    got = [(r.play_id, r.seconds, r.stream, r.end_reason) for r in rows()]
    assert got == [("r1", 150, True, "finished"), ("h1", 20, True, "finished"), ("h2", 10, False, "skipped")]
    assert get(client, "/api/stats/overview", days=7)["totals"]["streams"] == 2
