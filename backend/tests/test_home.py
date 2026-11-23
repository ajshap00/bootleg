"""Home endpoints: new releases (background refresh, Spotify mocked) and rediscover (DB only)."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

from sqlmodel import Session

from app import db, external_cache
from app import spotify_catalog as spc
from app.models import ExternalCache
from app.routers import home
from test_stats import NOW, play, put_tracks, uid
from conftest import track

TODAY = datetime.now(timezone.utc).date()


def day(n: int) -> str:
    return (TODAY - timedelta(days=n)).isoformat()


def alb(aid: str, name: str, date: str, kind: str = "album", precision: str = "day", n: int = 10) -> dict:
    return {"id": aid, "name": name, "album_type": kind, "release_date": date, "release_date_precision": precision,
            "total_tracks": n, "artists": [{"id": "sp1", "name": "Wayne"}],
            "images": [{"url": f"https://i.scdn.co/{aid}", "width": 640}]}


class Fake:
    def __init__(self, fail_for: str | None = None):
        self.calls: list[tuple[str, dict]] = []
        self.fail_for = fail_for

    async def __call__(self, path, params=None):
        self.calls.append((path, params or {}))
        if path == "search":
            q = params["q"]
            if q == self.fail_for:
                raise spc.SpotifyError("boom")
            return {"artists": {"items": [{"id": f"id_{q}", "name": q}]}}
        group = params["include_groups"]
        if group == "album":
            items = [alb("A" * 22, "New LP", day(5)), alb("B" * 22, "Old LP", day(200)),
                     alb("C" * 22, "Future", (TODAY + timedelta(days=9)).isoformat()),
                     alb("D" * 22, "Yearly", "2026", precision="year")]
        else:
            items = [alb("E" * 22, "New LP (Deluxe)", day(3), kind="single", n=2),
                     alb("F" * 22, "Hot Single", day(1), kind="single", n=1)]
        return {"items": items}


def setup_user(client, login, monkeypatch, fake):
    login()
    monkeypatch.setattr(spc, "enabled", lambda: True)
    monkeypatch.setattr(spc, "_get", fake)
    t = track("a1111111111", title="S", artist="Wayne", artistId="UCwayne", album="X")
    put_tracks(t)
    play(t, at=NOW - timedelta(days=2), n=3)
    return uid()


def test_disabled_is_empty(login, client):
    login()
    assert client.get("/api/home/new-releases").json() == {"items": [], "pending": False, "updatedAt": None}


def test_pending_then_refreshed(login, client, monkeypatch):
    fake = Fake()
    user = setup_user(client, login, monkeypatch, fake)
    started: list[int] = []

    async def noop(u):
        started.append(u)

    with monkeypatch.context() as m:
        m.setattr(home, "refresh_new_releases", noop)
        r = client.get("/api/home/new-releases").json()
    assert r == {"items": [], "pending": True, "updatedAt": None}
    assert not fake.calls

    asyncio.run(home.refresh_new_releases(user))
    r = client.get("/api/home/new-releases").json()
    assert r["pending"] is False and r["updatedAt"]
    assert [i["title"] for i in r["items"]] == ["Hot Single", "New LP"]  # newest first, Deluxe deduped, 90 days
    top = r["items"][0]
    assert top["browseId"] == "spotify:" + "F" * 22 and top["artistId"] == "UCwayne" and top["kind"] == "single"
    assert top["releaseDate"] == day(1) and top["trackCount"] == 1
    assert top["artworkUrl"].startswith("/api/img?u=")
    link = external_cache.read_cache("catartist:spotify:" + "A" * 22, timedelta(days=1))
    assert link == {"v": "UCwayne"}
    # fresh: the next call neither refreshes nor goes to Spotify
    n = len(fake.calls)
    assert client.get("/api/home/new-releases").json()["pending"] is False
    assert len(fake.calls) == n


def test_one_artist_failing_marks_incomplete(login, client, monkeypatch):
    fake = Fake(fail_for="Drake")
    user = setup_user(client, login, monkeypatch, fake)
    other = track("b1111111111", title="T", artist="Drake", artistId="UCdrake", album="Y")
    put_tracks(other)
    play(other, at=NOW - timedelta(days=1), n=2)
    asyncio.run(home.refresh_new_releases(user))
    hit = home._read(user)
    assert hit and hit[0]["complete"] is False and len(hit[0]["items"]) == 2
    # incomplete results go stale after 30 minutes
    assert client.get("/api/home/new-releases").json()["pending"] is False
    with Session(db.get_engine()) as s_:
        row = s_.get(ExternalCache, home._key(user))
        row.fetched_at = datetime.now(timezone.utc) - timedelta(hours=1)
        s_.add(row)
        s_.commit()
    monkeypatch.setattr(home, "refresh_new_releases", lambda u: asyncio.sleep(0))
    r = client.get("/api/home/new-releases").json()
    assert r["pending"] is True and len(r["items"]) == 2


def test_all_artists_failing_writes_nothing(login, client, monkeypatch):
    fake = Fake(fail_for="Wayne")
    user = setup_user(client, login, monkeypatch, fake)
    asyncio.run(home.refresh_new_releases(user))
    assert home._read(user) is None
    # A failed refresh is not retried on every poll: the endpoint stops reporting pending for a while.
    started: list[int] = []

    async def count(u):
        started.append(u)

    monkeypatch.setattr(home, "refresh_new_releases", count)
    assert client.get("/api/home/new-releases").json()["pending"] is False
    assert not started
    monkeypatch.setitem(home._failed_at, user, home._failed_at[user] - home.FAIL_COOLDOWN - 1)
    assert client.get("/api/home/new-releases").json()["pending"] is True
    home._failed_at.pop(user, None)


def test_album_beats_single_of_same_title(login, client, monkeypatch):
    class Twins(Fake):
        async def __call__(self, path, params=None):
            if path == "search":
                return await super().__call__(path, params)
            if params["include_groups"] == "album":
                return {"items": [alb("G" * 22, "BULLY", day(20), n=12)]}
            return {"items": [alb("H" * 22, "BULLY", day(2), kind="single", n=1)]}

    user = setup_user(client, login, monkeypatch, Twins())
    asyncio.run(home.refresh_new_releases(user))
    items = home._read(user)[0]["items"]
    assert [(i["title"], i["kind"]) for i in items] == [("BULLY", "album")]


def test_artist_recent_drops_non_day_precision(monkeypatch):
    fake = Fake()
    monkeypatch.setattr(spc, "_get", fake)
    rows = asyncio.run(spc.artist_recent("sp1"))
    assert {r["title"] for r in rows} == {"New LP", "Old LP", "Future", "New LP (Deluxe)", "Hot Single"}
    assert all(r["date"] and len(r["date"]) == 10 for r in rows)
    assert [c[1]["include_groups"] for c in fake.calls] == ["album", "single"]


def test_rediscover(login, client):
    login()
    old = track("a1111111111", title="Old", artist="Gone", artistId="UCgone", album="Oldie", albumId="MPREold")
    few = track("b1111111111", title="Few", artist="Gone2", artistId="UCg2", album="Few", albumId="MPREfew")
    recent = track("c1111111111", title="New", artist="Here", artistId="UChere", album="Fresh", albumId="MPREnew")
    put_tracks(old, few, recent)
    play(old, at=NOW - timedelta(days=100), n=12)
    play(few, at=NOW - timedelta(days=100), n=2)
    play(recent, at=NOW - timedelta(days=3), n=12)
    r = client.get("/api/home/rediscover").json()
    assert [a["albumId"] for a in r["albums"]] == ["MPREold"]
    assert r["albums"][0]["streams"] == 12 and r["albums"][0]["artist"] == "Gone"
    assert r["albums"][0]["lastPlayedAt"].endswith("Z")
    assert [a["artistId"] for a in r["artists"]] == ["UCgone"]
