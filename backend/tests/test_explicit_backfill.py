"""Explicit-flag backfill of stored tracks / saved albums, against a fake YT Music (no network)."""
from __future__ import annotations

import asyncio
import json

import pytest
from sqlmodel import Session

from app import db, explicit_backfill, schemas as s
from app import youtube_service as yt
from app.models import SavedAlbum, TrackRow, User
from app.tracks_repo import upsert_track

from conftest import track

ALBUM = "MPREb_album0001"
ALBUM_TWO = "MPREb_album0002"


class FakeYTM:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.fail = False
        self.albums = {
            ALBUM: {"isExplicit": False, "tracks": [
                {"videoId": "explicit001", "title": "Dirty", "isExplicit": True},
                {"videoId": "cleanclean1", "title": "Clean", "isExplicit": False},
                {"videoId": None, "title": "Renamed Song", "isExplicit": True},
            ]},
            ALBUM_TWO: {"isExplicit": False, "tracks": [{"videoId": "orphan00001", "title": "Lost", "isExplicit": True}]},
        }

    def get_album(self, browse_id):
        self.calls.append(("album", browse_id))
        if self.fail:
            raise RuntimeError("429 Too Many Requests")
        return self.albums[browse_id]

    def get_watch_playlist(self, video_id, limit=1, radio=False):
        self.calls.append(("watch", video_id))
        if self.fail:
            raise RuntimeError("429 Too Many Requests")
        album = {"name": "Two", "id": ALBUM_TWO} if video_id == "orphan00001" else None
        return {"tracks": [{"videoId": video_id, "title": "x", "album": album}]}


@pytest.fixture()
def ytm(tmp_path, monkeypatch):
    db.set_engine(db._make_engine(f"sqlite:///{tmp_path / 'explicit.db'}"))
    db.init_db()
    fake = FakeYTM()
    monkeypatch.setattr(yt, "_ytmusic", lambda: fake)
    return fake


def old_json(**kw) -> str:
    """A Track payload as stored before `explicit` existed (no such key)."""
    data = track(**kw)
    data.pop("explicit", None)
    return json.dumps(data)


def seed(rows: dict[str, str], albums: tuple[str, ...] = ()) -> None:
    with Session(db.get_engine()) as session:
        session.add(User(id=1, username="u", password_hash="x"))
        session.flush()
        for tid, data in rows.items():
            session.add(TrackRow(id=tid, data=data))
        for b in albums:
            session.add(SavedAlbum(user_id=1, browse_id=b, data=s.AlbumSummary(browse_id=b, title="A").model_dump_json(by_alias=True)))
        session.commit()


def stored() -> tuple[dict[str, bool], dict[str, bool]]:
    with Session(db.get_engine()) as session:
        from sqlmodel import select

        tracks = {r.id: s.Track.model_validate_json(r.data).explicit for r in session.exec(select(TrackRow)).all()}
        albums = {r.browse_id: s.AlbumSummary.model_validate_json(r.data).explicit for r in session.exec(select(SavedAlbum)).all()}
    return tracks, albums


def run(**kw) -> int:
    return asyncio.run(explicit_backfill.backfill(delay=0, pause=0, **kw))


def standard_seed() -> None:
    seed({
        "explicit001": old_json(video_id="explicit001", title="Dirty", albumId=ALBUM),
        "cleanclean1": old_json(video_id="cleanclean1", title="Clean", albumId=ALBUM),
        "otherid0001": old_json(video_id="otherid0001", title="Renamed Song", albumId=ALBUM),  # matched by title
        "orphan00001": old_json(video_id="orphan00001", title="Lost"),  # no album: watch finds it
        "upload00001": old_json(video_id="upload00001", source="youtube"),  # plain upload: no lookup
        "sc:123": json.dumps(track("sc:123", source="soundcloud") | {"videoId": "sc:123"}),
        "spotify:abc": json.dumps(track("spotify:abc", source="spotify")),
        "explicit001@30": json.dumps(track("explicit001@30") | {"videoId": "explicit001"}),
    }, albums=(ALBUM,))


def test_backfill_sets_explicit_from_album_and_watch(ytm):
    standard_seed()
    assert run() == 4  # three tracks + the saved album
    tracks, albums = stored()
    assert tracks == {
        "explicit001": True, "cleanclean1": False, "otherid0001": True, "orphan00001": True, "upload00001": False,
        "sc:123": False, "spotify:abc": False, "explicit001@30": False,
    }
    assert albums == {ALBUM: True}  # header says false; an explicit track badges the album
    # One get_album per album, a watch only for the album-less song, nothing for skipped ids.
    assert sorted(ytm.calls) == [("album", ALBUM), ("album", ALBUM_TWO), ("watch", "orphan00001")]


def test_second_run_is_free_and_repairs_stale_saves(ytm):
    standard_seed()
    run()
    ytm.calls.clear()
    # A stale client copy (no explicit) overwrote the row directly.
    with Session(db.get_engine()) as session:
        row = session.get(TrackRow, "explicit001")
        row.data = old_json(video_id="explicit001", title="Dirty", albumId=ALBUM)
        session.add(row)
        session.commit()
    assert run() == 1
    assert ytm.calls == []
    assert stored()[0]["explicit001"] is True


def test_failures_leave_nothing_marked_and_retry_next_start(ytm):
    standard_seed()
    ytm.fail = True
    assert run() == 0
    assert stored()[0]["explicit001"] is False
    ytm.fail = False
    ytm.calls.clear()
    assert run() == 4
    assert stored()[0]["explicit001"] is True


def test_consecutive_failures_end_the_run(ytm):
    seed({f"vid{n:08d}": old_json(video_id=f"vid{n:08d}", albumId=f"MPREb_fail{n}") for n in range(6)})
    ytm.fail = True
    run()
    assert len(ytm.calls) == explicit_backfill.MAX_FAILURES


def test_lookup_budget_continues_next_start(ytm):
    standard_seed()
    run(max_lookups=1)
    assert len(ytm.calls) == 1
    ytm.calls.clear()
    run()
    assert ("album", ALBUM) not in ytm.calls  # done last time
    assert stored()[0] == {
        "explicit001": True, "cleanclean1": False, "otherid0001": True, "orphan00001": True, "upload00001": False,
        "sc:123": False, "spotify:abc": False, "explicit001@30": False,
    }


def test_upsert_keeps_stored_explicit(ytm):
    seed({})
    with Session(db.get_engine()) as session:
        upsert_track(session, s.Track.model_validate(track("explicit001", explicit=True)))
        session.commit()
        upsert_track(session, s.Track.model_validate(track("explicit001", title="Renamed")))  # stale copy: no flag
        session.commit()
        t = s.Track.model_validate_json(session.get(TrackRow, "explicit001").data)
    assert (t.title, t.explicit) == ("Renamed", True)


def test_cached_false_never_clears_a_stored_true(ytm):
    standard_seed()
    run()
    with Session(db.get_engine()) as session:  # later saved as explicit from a fuller source
        upsert_track(session, s.Track.model_validate(track("upload00001", source="youtube", explicit=True)))
        session.commit()
    run()
    assert stored()[0]["upload00001"] is True


def test_title_fallback_ignores_blank_and_conflicting_titles():
    answer = explicit_backfill.AlbumAnswer({"tracks": [
        {"videoId": None, "title": "ちょっと", "isExplicit": True},
        {"videoId": None, "title": "Intro", "isExplicit": True},
        {"videoId": None, "title": "INTRO", "isExplicit": False},
    ]})
    assert answer.track(s.Track.model_validate(track("aaaaaaaaaaa", title="Другая песня"))) is False
    assert answer.track(s.Track.model_validate(track("bbbbbbbbbbb", title="Intro"))) is False
    assert answer.explicit is True
