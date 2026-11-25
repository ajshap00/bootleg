"""Personalized search: taste profile, personal search, unreleased search, artistGenres on /api/search."""
from __future__ import annotations

import asyncio
import json
import time
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session

from app import db, genres, taste
from app import schemas as s
from app.external_cache import write_cache
from app.models import HistoryRow, Like, Playlist, PlaylistEntry, TrackRow, User
from app.routers import catalog
from app.routers import taste as taste_router
from conftest import track

NOW = datetime.now(timezone.utc).replace(microsecond=0)
OLD = NOW - timedelta(days=800)
COLE = "UCcole0000000000000000000"
KANYE = "UCkanye000000000000000000"


def uid(name: str = "alice") -> int:
    with Session(db.get_engine()) as session:
        return next(u.id for u in session.query(User).all() if u.username == name)


def put(*tracks: dict) -> None:
    with Session(db.get_engine()) as session:
        for t in tracks:
            session.merge(TrackRow(id=t["id"], data=json.dumps(t)))
        session.commit()


def play(t: dict, n: int = 1, *, at: datetime = OLD, user: str = "alice", stream: bool | None = None) -> None:
    with Session(db.get_engine()) as session:
        u = uid(user)
        for i in range(n):
            session.add(HistoryRow(user_id=u, track_id=t["id"], played_at=at + timedelta(seconds=i), stream=stream))
        session.commit()


def like(t: dict, user: str = "alice") -> None:
    with Session(db.get_engine()) as session:
        session.add(Like(user_id=uid(user), track_id=t["id"]))
        session.commit()


def in_playlist(t: dict, user: str = "alice") -> None:
    with Session(db.get_engine()) as session:
        p = Playlist(user_id=uid(user), name="mix")
        session.add(p)
        session.flush()
        session.add(PlaylistEntry(playlist_id=p.id, track_id=t["id"]))
        session.commit()


def spotify(sid: str, title: str, artist: str, artist_id: str | None = None) -> dict:
    return track(f"spotify:{sid}", title=title, artist=artist, source="spotify", id=f"spotify:{sid}",
                 artistId=artist_id, artworkUrl=None)


def get(client, path: str, **q):
    r = client.get(path, params=q)
    assert r.status_code == 200, r.text
    return r.json()


def personal(client, q: str) -> list[tuple[str, int, bool]]:
    body = get(client, "/api/search/personal", q=q)
    assert body["query"] == q.strip()
    assert all(h["origin"] == "library" for h in body["tracks"])
    return [(h["track"]["title"], h["plays"], h["liked"]) for h in body["tracks"]]


# ---------------------------------------------------------------- taste profile

def test_taste_weights_recency_merging_and_bonuses(login, client):
    login()
    cole_yt = track("cole0000001", title="Love Yourz", artist="J. Cole", artistId=COLE)
    cole_sp = spotify("cole2", "No Role Modelz", "J.Cole")  # no artistId, other spelling: same artist
    recent = track("recent00001", title="New", artist="Recent Artist", artistId="UCrecent")
    old = track("old00000001", title="Old", artist="Old Artist", artistId="UColdartist")
    liked = track("liked000001", title="Hearted", artist="Liked Only")
    listed = track("listed00001", title="Listed", artist="Playlist Only")
    skipped = track("skip0000001", title="Skipped", artist="Skipped Artist")
    put(cole_yt, cole_sp, recent, old, liked, listed, skipped)
    play(cole_yt, 10)
    play(cole_sp, 8)
    play(recent, 7, at=NOW - timedelta(days=10))  # 7 recent streams count 14
    play(old, 12)  # 12 old streams count 12
    play(skipped, 50, stream=False)  # skips never count
    like(liked)
    in_playlist(listed)

    body = get(client, "/api/me/taste")
    assert set(body) == {"artists", "genres", "updatedAt"}
    names = [a["name"] for a in body["artists"]]
    assert names == ["J. Cole", "Recent Artist", "Old Artist", "Liked Only", "Playlist Only"]
    cole = body["artists"][0]
    assert cole == {"name": "J. Cole", "artistId": COLE, "weight": 1.0}
    w = {a["name"]: a["weight"] for a in body["artists"]}
    assert w["Recent Artist"] == pytest.approx((14 / 18) ** 0.5, abs=1e-3)
    assert w["Old Artist"] == pytest.approx((12 / 18) ** 0.5, abs=1e-3)
    assert w["Liked Only"] == pytest.approx((taste.LIKE_BONUS / 18) ** 0.5, abs=1e-3)
    assert w["Playlist Only"] == pytest.approx((taste.PLAYLIST_BONUS / 18) ** 0.5, abs=1e-3)
    assert body["artists"][3]["artistId"] is None
    assert body["genres"] == []


def test_taste_genres_weighted_and_misses_scheduled_once_per_build(login, client, monkeypatch):
    login()
    a = track("gena0000001", title="A", artist="Rapper", artistId="UCrapper")
    b = track("genb0000001", title="B", artist="Singer", artistId="UCsinger")
    c = track("genc0000001", title="C", artist="Unknown Act")
    put(a, b, c)
    play(a, 16)
    play(b, 4)
    play(c, 1)
    write_cache(genres.cache_key("Rapper"), {"v": ["hip hop", "rap"]})
    write_cache(genres.cache_key("Singer"), {"v": ["r&b", "hip hop"]})
    scheduled: list[list[str]] = []
    monkeypatch.setattr(genres, "schedule", lambda names: scheduled.append(list(names)) or set())

    body = get(client, "/api/me/taste")
    g = {x["name"]: x["weight"] for x in body["genres"]}
    assert list(g)[0] == "hip hop" and g["hip hop"] == 1.0  # 1 + 0.5
    assert g["rap"] == pytest.approx(1 / 1.5, abs=1e-3)
    assert g["r&b"] == pytest.approx(0.5 / 1.5, abs=1e-3)
    assert scheduled == [["Unknown Act"]]
    get(client, "/api/me/taste")  # cached: no second build, nothing queued again
    get(client, "/api/search/personal", q="abc")
    assert scheduled == [["Unknown Act"]]


def test_streams_match_stats(login, client):
    """Old plays only (no recency bonus): taste order and song plays are Stats' all-time numbers."""
    login()
    a1 = track("pa000000001", title="Love Song", artist="Alpha", artistId="UCalpha")
    a2 = spotify("pa2", "Love Song", "Alpha")  # same song from a Spotify import
    b = track("pb000000001", title="Beta Love", artist="Beta feat. Gamma", artistId="UCbeta")
    put(a1, a2, b)
    play(a1, 3)
    play(a2, 4)
    play(a2, 9, stream=False)
    play(b, 6)
    play(b, 2, stream=None)  # rows from before the verdict was stored count

    stats = get(client, "/api/stats/overview", days=0)
    taste_names = [a["name"] for a in get(client, "/api/me/taste")["artists"]]
    assert taste_names == [a["name"] for a in stats["artists"]] == ["Beta", "Alpha"]
    song_streams = {t["track"]["title"]: t["streams"] for t in stats["tracks"]}
    assert {(t, p) for t, p, _l in personal(client, "love")} == set(song_streams.items()) == {("Beta Love", 8), ("Love Song", 7)}
    hits = get(client, "/api/search/personal", q="love song")["tracks"]
    assert [h["track"]["id"] for h in hits] == ["pa000000001"]  # the playable copy represents the song


# ---------------------------------------------------------------- personal search

def test_personal_search_token_and_prefix_rules(login, client):
    login()
    titles = {"Love Me Not": 9, "Love Yourz": 8, "Lovely": 7, "Glove Box": 6, "The Lord": 5, "Rock & Roll": 4,
              "Café Del Mar": 3, "Lo": 2}
    tracks = {t: track(f"tok{i:08d}", title=t, artist="X", artistId="UCx") for i, t in enumerate(titles)}
    put(*tracks.values())
    for t, n in titles.items():
        play(tracks[t], n)
    names = lambda q: [t for t, _p, _l in personal(client, q)]  # noqa: E731
    assert names("love") == ["Love Me Not", "Love Yourz", "Lovely"]  # prefix; never inside a word
    assert names("LOV") == ["Love Me Not", "Love Yourz", "Lovely"]
    assert names("lo") == ["Lo"]  # under 3 characters: whole words only
    assert names("love me") == ["Love Me Not"]
    assert names("yourz love") == ["Love Yourz"]  # any order
    assert names("the love") == names("love")  # stopwords dropped
    assert names("the") == ["The Lord"]  # a query of stopwords only must match them
    assert names("rock and roll") == ["Rock & Roll"]
    assert names("cafe") == ["Café Del Mar"]
    assert names("love yo") == []  # "yo" is the last word but under 3 characters
    assert names("love the") == ["Love Me Not", "Love Yourz"]  # "love" was finished: a whole word now
    for q in ("", " ", "l", "!!", "é"):
        assert get(client, "/api/search/personal", q=q)["tracks"] == []


def test_personal_search_sources_order_and_limit(login, client):
    login()
    many = [track(f"many{i:07d}", title=f"Night {i}", artist="Y", artistId="UCy") for i in range(20)]
    liked_only = track("likedonly01", title="Night Liked", artist="Z")
    listed_only = track("listedonl01", title="Night Listed", artist="Z")
    skipped = track("skippedonl1", title="Night Skipped", artist="Z")
    put(*many, liked_only, listed_only, skipped)
    for i, t in enumerate(many):
        play(t, i + 1)
    like(many[0])
    like(liked_only)
    in_playlist(listed_only)
    play(skipped, 3, stream=False)

    hits = personal(client, "night")
    assert len(hits) == 20
    assert [p for _t, p, _l in hits] == list(range(20, 0, -1))
    hits = personal(client, "night liked") + personal(client, "night listed") + personal(client, "night skipped")
    assert hits == [("Night Liked", 0, True), ("Night Listed", 0, False)]
    assert ("Night 0", 1, True) in personal(client, "night 0")


def test_personal_search_keeps_room_for_exact_titles(login, client):
    login()
    many = [track(f"lov{i:07d}x", title=f"Love Song {i}", artist="Y") for i in range(25)]
    exact = track("exactlove01", title="Love", artist="Keyshia Cole")
    prefix = track("lovelyxxx01", title="Lovely", artist="Z")
    put(*many, exact, prefix)
    for i, t in enumerate(many):
        play(t, 100 - i)
    play(exact, 1)
    play(prefix, 2)
    names = [t for t, _p, _l in personal(client, "love")]
    assert len(names) == 20
    assert names[:14] == [f"Love Song {i}" for i in range(14)]
    assert "Love" in names  # exact whole-word title kept despite 1 play
    assert "Lovely" not in names[:names.index("Love")]  # a prefix match does not take an exact slot


def test_personal_search_applies_overrides(login, client):
    login()
    t = track("ovr00000001", title="Dreams", artist="Q")
    put(t)
    play(t, 2)
    with Session(db.get_engine()) as session:
        from app import overrides
        from app.models import TrackOverride

        session.add(TrackOverride(track_id=t["id"], artist="Q Corrected"))
        session.commit()
        overrides.reload(session)
    hits = get(client, "/api/search/personal", q="dreams")["tracks"]
    assert hits[0]["track"]["artist"] == "Q Corrected"


def test_per_user_isolation(login, client, make_user):
    login()
    t = track("iso00000001", title="Secret Love", artist="Alice Fav", artistId="UCalicefav")
    put(t)
    play(t, 5)
    like(t)
    assert personal(client, "love") == [("Secret Love", 5, True)]
    assert get(client, "/api/me/taste")["artists"]
    client.post("/api/auth/logout")
    login("bob")
    assert personal(client, "love") == []
    assert get(client, "/api/me/taste")["artists"] == []
    assert get(client, "/api/search/unreleased", q="love")["tracks"] == []


def test_endpoints_require_auth(client):
    for path in ("/api/me/taste", "/api/search/personal?q=love", "/api/search/unreleased?q=love"):
        assert client.get(path).status_code == 401, path


# ---------------------------------------------------------------- unreleased search

def unrel(vid: str, title: str, artist: str, artist_id: str) -> s.Track:
    return s.Track(id=vid, video_id=vid, source="youtube", title=title, original_title=title, artist=artist,
                   artist_id=artist_id, duration=200, labels=["leak"])


def test_unreleased_search_time_box_partial_and_cache_first(login, client, monkeypatch):
    login()
    fast = track("fast0000001", title="F", artist="Fast", artistId="UCfast")
    slow = track("slow0000001", title="S", artist="Slow", artistId="UCslow")
    warm = track("warm0000001", title="W", artist="Warm", artistId="UCwarm")
    played = track("awesome0001", title="Awesome (Unreleased)", artist="Fast", artistId="UCfast", source="youtube")
    put(fast, slow, warm, played)
    play(fast, 30)
    play(slow, 20)
    play(warm, 10)
    play(played, 4)
    like(played)
    catalog.unreleased_cache.set("UCwarm", s.UnreleasedResults(tracks=[unrel("warmawesom1", "Awesome Leak", "Warm", "UCwarm")]))
    calls: list[str] = []

    async def fake(bid: str) -> s.UnreleasedResults:
        calls.append(bid)
        if bid == "UCslow":
            await asyncio.sleep(3)
            return s.UnreleasedResults(tracks=[unrel("slowawesom1", "Awesome", "Slow", "UCslow")])
        return s.UnreleasedResults(tracks=[unrel("awesome0001", "Awesome (Unreleased)", "Fast", "UCfast"),
                                           unrel("fastother01", "Other Song", "Fast", "UCfast"),
                                           unrel("fastawe0002", "Awesomeness", "Fast", "UCfast")])

    monkeypatch.setattr(catalog, "_unreleased_results", fake)
    monkeypatch.setattr(taste_router, "UNRELEASED_BUDGET", 0.4)
    get(client, "/api/me/taste")  # the profile is built; the box below is about the shelves
    started = time.monotonic()
    body = get(client, "/api/search/unreleased", q="awesome")
    assert time.monotonic() - started < 1.5
    assert sorted(calls) == ["UCfast", "UCslow"]  # UCwarm came from the shelf cache
    assert all(h["origin"] == "unreleased" for h in body["tracks"])
    assert [(h["track"]["id"], h["plays"], h["liked"]) for h in body["tracks"]] == [
        ("awesome0001", 4, True), ("fastawe0002", 0, False), ("warmawesom1", 0, False)]
    assert get(client, "/api/search/unreleased", q="a")["tracks"] == []


def test_unreleased_search_never_errors_when_every_shelf_fails(login, client, monkeypatch):
    login()
    a = track("fail0000001", title="F", artist="Failing", artistId="UCfail")
    put(a)
    play(a, 3)

    async def boom(_bid):
        raise RuntimeError("YouTube down")

    monkeypatch.setattr(catalog, "_unreleased_results", boom)
    assert get(client, "/api/search/unreleased", q="song")["tracks"] == []


def test_profile_build_warms_top_unreleased_once(login, client, monkeypatch):
    login()
    tracks = [track(f"warm{i:07d}", title=f"T{i}", artist=f"Artist {i}", artistId=f"UCart{i}") for i in range(7)]
    tracks.append(track("noid0000001", title="N", artist="No Id Artist"))
    put(*tracks)
    for i, t in enumerate(tracks):
        play(t, 100 - i)
    calls: list[str] = []
    running = {"now": 0, "max": 0}

    async def fake(bid: str) -> s.UnreleasedResults:
        calls.append(bid)
        running["now"] += 1
        running["max"] = max(running["max"], running["now"])
        await asyncio.sleep(0.05)
        running["now"] -= 1
        if bid == "UCart1":
            raise RuntimeError("logged, not raised")
        return s.UnreleasedResults()

    monkeypatch.setattr(catalog, "_unreleased_results", fake)
    monkeypatch.setattr(taste, "WARM_UNRELEASED", True)
    get(client, "/api/me/taste")
    get(client, "/api/me/taste")
    time.sleep(0.5)
    assert calls == [f"UCart{i}" for i in range(5)]
    assert running["max"] <= taste.WARM_CONCURRENCY


# ---------------------------------------------------------------- artistGenres on /api/search

def test_search_artist_genres_shared_cache_safe(login, client, monkeypatch):
    login()
    songs = [s.Track(**track("srch0000001", title="Song", artist="Kanye West feat. Jay-Z")),
             s.Track(**track("srch0000002", title="Song 2", artist="Unknown Person"))]
    results = s.SearchResults(query="q", songs=songs,
                              artists=[s.ArtistSummary(browse_id=KANYE, name="Unknown Person")],
                              albums=[s.AlbumSummary(browse_id="MPREb1", title="Album", artist="Empty Genres")])

    async def fake_search(_q):
        return results, False

    monkeypatch.setattr(catalog.spc, "enabled", lambda: False)
    monkeypatch.setattr(catalog.yt, "search_with_status", fake_search)
    write_cache(genres.cache_key("Kanye West"), {"v": ["hip hop"]})
    write_cache(genres.cache_key("Empty Genres"), {"v": []})
    scheduled: list[list[str]] = []
    monkeypatch.setattr(genres, "schedule", lambda names: scheduled.append(list(names)) or set())

    body = get(client, "/api/search", q="genre query unique")
    # Keyed by the exact credit shown and by its primary artist.
    assert body["artistGenres"] == {"Kanye West feat. Jay-Z": ["hip hop"], "Kanye West": ["hip hop"]}
    assert scheduled == [["Unknown Person"]]
    assert catalog.search_cache.get("genre query unique").artist_genres == {}  # never in the shared cache
    assert "artistGenres" not in results.model_dump(by_alias=True, exclude_defaults=True)
    assert get(client, "/api/search", q="")["artistGenres"] == {}
