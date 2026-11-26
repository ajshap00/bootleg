from conftest import track


def test_likes_roundtrip_newest_first(login, client):
    login()
    client.put("/api/library/likes", json=track("a1111111111"))
    client.put("/api/library/likes", json=track("b2222222222@120", videoId="b2222222222", segmentStart=120, segmentEnd=200, parentVideoId="b2222222222"))
    client.put("/api/library/likes", json=track("a1111111111"))  # idempotent
    assert client.get("/api/library/like-ids").json() == ["b2222222222@120", "a1111111111"]
    likes = client.get("/api/library/likes").json()
    assert likes[0]["segmentStart"] == 120 and likes[0]["parentVideoId"] == "b2222222222"
    assert client.delete("/api/library/likes/b2222222222@120").json() == {"ok": True}
    assert client.get("/api/library/like-ids").json() == ["a1111111111"]


def test_saved_albums_and_artists(login, client):
    login()
    album = {"browseId": "MPREb_1", "title": "T", "artist": "A", "year": "2020", "artworkUrl": None, "kind": "album"}
    artist = {"browseId": "UC1", "name": "N", "artworkUrl": None, "subscribers": "1M"}
    assert client.put("/api/library/albums", json=album).json() == {"ok": True}
    assert client.put("/api/library/artists", json=artist).json() == {"ok": True}
    assert client.get("/api/library/albums").json() == [{**album, "explicit": False}]
    assert client.get("/api/library/artists").json() == [artist]
    client.delete("/api/library/albums/MPREb_1")
    client.delete("/api/library/artists/UC1")
    assert client.get("/api/library/albums").json() == [] and client.get("/api/library/artists").json() == []


def test_history_resume_stats(login, client):
    login()
    client.post("/api/history", json={"track": track("a1111111111", artist="X"), "position": 31})
    client.post("/api/history", json={"track": track("a1111111111", artist="X")})
    client.post("/api/history", json={"track": track("b2222222222", artist="Y")})
    hist = client.get("/api/history?limit=2").json()
    assert [h["track"]["id"] for h in hist] == ["b2222222222", "a1111111111"]
    stats = client.get("/api/stats/overview?days=30").json()
    assert stats["totals"]["streams"] == 3 and stats["totals"]["seconds"] == 600 and stats["range"]["days"] == 30
    top = stats["artists"][0]
    assert (top["name"], top["artistId"], top["streams"], top["artworkUrl"]) == ("X", None, 2, track("a1111111111")["artworkUrl"])
    assert stats["tracks"][0]["streams"] == 2
    assert client.get("/api/resume/a1111111111").json() == {"position": None}
    client.put("/api/resume/a1111111111", json={"position": 123.5})
    assert client.get("/api/resume/a1111111111").json() == {"position": 123.5}
    client.put("/api/resume/a1111111111", json={"position": 0})
    assert client.get("/api/resume/a1111111111").json() == {"position": None}


def test_sharing_flow(login, client, make_user):
    login("alice")
    make_user("bob")
    pid = client.post("/api/playlists", json={"name": "Mix", "tracks": [track("a1111111111"), track("b2222222222")]}).json()["id"]
    r = client.post("/api/shares", json={"toUserId": 2, "kind": "playlist", "playlistId": pid, "message": "enjoy"})
    assert r.status_code == 200
    body = r.json()
    assert body["from"]["username"] == "alice" and body["playlist"]["trackCount"] == 2 and body["seen"] is False
    assert client.post("/api/shares", json={"toUserId": 2, "kind": "track", "track": track("c3333333333")}).status_code == 200
    assert client.post("/api/shares", json={"toUserId": 1, "kind": "track", "track": track("c3333333333")}).status_code == 400

    client.post("/api/auth/login", json={"username": "bob", "password": "pw-12345"})
    inbox = client.get("/api/shares").json()
    assert [i["kind"] for i in inbox] == ["track", "playlist"]
    assert client.post(f"/api/shares/{inbox[0]['id']}/seen").json() == {"ok": True}
    accepted = client.post(f"/api/shares/{inbox[1]['id']}/accept").json()
    assert accepted["name"] == "Mix" and accepted["trackCount"] == 2
    assert [p["name"] for p in client.get("/api/playlists").json()] == ["Mix"]
    assert all(i["seen"] for i in client.get("/api/shares").json())
    client.post("/api/auth/login", json={"username": "alice", "password": "pw-12345"})
    assert client.post(f"/api/shares/{inbox[0]['id']}/seen").status_code == 404  # not the recipient


def test_sent_shares_list_recipient_and_seen(login, client, make_user):
    login("alice")
    make_user("bob")
    pid = client.post("/api/playlists", json={"name": "Mix", "tracks": [track("a1111111111")]}).json()["id"]
    client.post("/api/shares", json={"toUserId": 2, "kind": "playlist", "playlistId": pid})
    client.post("/api/shares", json={"toUserId": 2, "kind": "track", "track": track("c3333333333")})
    sent = client.get("/api/shares/sent").json()
    assert [x["kind"] for x in sent] == ["track", "playlist"]  # newest first
    assert all(x["to"]["username"] == "bob" and x["from"]["username"] == "alice" and x["seen"] is False for x in sent)
    assert sent[0]["track"]["id"] == "c3333333333" and sent[1]["playlist"]["name"] == "Mix"

    client.post("/api/auth/login", json={"username": "bob", "password": "pw-12345"})
    assert client.get("/api/shares/sent").json() == []  # bob sent nothing
    inbox = client.get("/api/shares").json()
    assert all(i["to"] is None for i in inbox)
    client.post(f"/api/shares/{inbox[0]['id']}/seen")

    client.post("/api/auth/login", json={"username": "alice", "password": "pw-12345"})
    assert [x["seen"] for x in client.get("/api/shares/sent").json()] == [True, False]
    client.post("/api/auth/logout")
    assert client.get("/api/shares/sent").status_code == 401


def test_accepting_a_playlist_share_twice_returns_the_same_copy(login, client, make_user):
    login("alice")
    make_user("bob")
    pid = client.post("/api/playlists", json={"name": "Mix", "tracks": [track("a1111111111")]}).json()["id"]
    client.post("/api/shares", json={"toUserId": 2, "kind": "playlist", "playlistId": pid})
    client.post("/api/auth/login", json={"username": "bob", "password": "pw-12345"})
    share_id = client.get("/api/shares").json()[0]["id"]
    first = client.post(f"/api/shares/{share_id}/accept").json()
    second = client.post(f"/api/shares/{share_id}/accept").json()
    assert first["id"] == second["id"]
    assert [p["name"] for p in client.get("/api/playlists").json()] == ["Mix"]
    client.delete(f"/api/playlists/{first['id']}")  # deleted copy: accepting again makes a new one
    third = client.post(f"/api/shares/{share_id}/accept").json()
    assert third["trackCount"] == 1 and len(client.get("/api/playlists").json()) == 1


def test_non_finite_and_negative_numbers_are_rejected(login, client):
    """NaN/Infinity would be stored as null and break every later read of the track."""
    login()
    for bad in ("NaN", "Infinity", "-Infinity", "1e999"):
        body = '{"track": %s}' % __import__("json").dumps(track("a1111111111")).replace('"duration": 200', f'"duration": {bad}')
        r = client.post("/api/history", content=body, headers={"content-type": "application/json"})
        assert r.status_code == 422, (bad, r.text)
    assert client.post("/api/history", json={"track": track("a1111111111", duration=-1)}).status_code == 422
    assert client.post("/api/history", json={"track": track("a1111111111"), "position": -5}).status_code == 422
    r = client.put("/api/resume/a1111111111", content='{"position": NaN}', headers={"content-type": "application/json"})
    assert r.status_code == 422
    assert client.put("/api/resume/a1111111111", json={"position": -1}).status_code == 422
    assert client.get("/api/history").json() == []


def test_a_bad_stored_track_never_fails_a_whole_list(login, client):
    from sqlmodel import Session

    from app.db import get_engine
    from app.models import TrackRow

    login()
    pid = client.post("/api/playlists", json={"name": "P", "tracks": [track("a1111111111"), track("b2222222222")]}).json()["id"]
    client.post("/api/history", json={"track": track("a1111111111")})
    client.post("/api/history", json={"track": track("b2222222222")})
    client.put("/api/library/likes", json=track("a1111111111"))
    client.put("/api/library/likes", json=track("b2222222222"))
    with Session(get_engine()) as session:
        row = session.get(TrackRow, "a1111111111")
        row.data = row.data.replace('"duration":200.0', '"duration":null')  # a NaN saved by an older version
        assert '"duration":null' in row.data
        session.add(row)
        broken = session.get(TrackRow, "b2222222222")
        broken.data = "{not json"
        session.add(broken)
        session.commit()
    pl = client.get(f"/api/playlists/{pid}")
    assert pl.status_code == 200
    assert [(e["track"]["id"], e["track"]["duration"]) for e in pl.json()["entries"]] == [("a1111111111", 0)]
    assert client.get("/api/history").status_code == 200
    assert [t["id"] for t in client.get("/api/library/likes").json()] == ["a1111111111"]
    assert client.get("/api/stats/overview?days=30").status_code == 200
    # saving the track again repairs it
    assert client.post("/api/history", json={"track": track("a1111111111")}).status_code == 200


def test_stats_custom_range_outside_1900_2100_is_422(login, client):
    login()
    for frm, to in (("0001-01-01", "0001-01-02"), ("9999-12-30", "9999-12-31"), ("1899-12-31", "1900-01-05")):
        assert client.get(f"/api/stats/overview?from={frm}&to={to}").status_code == 422
    assert client.get("/api/stats/overview?from=2026-01-01&to=2026-01-31").status_code == 200


def test_stored_source_upgrades_youtube_to_ytmusic_only(login, client):
    login()
    yt_copy = track("a1111111111", source="youtube")
    client.post("/api/history", json={"track": yt_copy})
    client.post("/api/history", json={"track": {**yt_copy, "source": "ytmusic", "videoId": "zzzzzzzzzzz"}})
    got = client.get("/api/history?limit=1").json()[0]["track"]
    assert (got["source"], got["videoId"]) == ("ytmusic", "a1111111111")  # source upgraded, audio frozen
    client.post("/api/history", json={"track": {**yt_copy, "source": "youtube"}})
    assert client.get("/api/history?limit=1").json()[0]["track"]["source"] == "ytmusic"  # never back
    client.post("/api/history", json={"track": {**yt_copy, "source": "soundcloud"}})
    assert client.get("/api/history?limit=1").json()[0]["track"]["source"] == "ytmusic"


def test_resolved_spotify_play_keeps_one_identity(login, client):
    """A `spotify:` track playing its YouTube match is one song: history, likes and the stored row
    keep the catalog id, and the row stays resolve-on-play (the server picks the audio each play)."""
    login()
    played = track("spotify:abc", videoId="yt000000001", source="spotify", title="Song", artist="Artist")
    client.put("/api/library/likes", json=played)
    client.post("/api/history", json={"track": played, "position": 30})
    client.post("/api/history", json={"track": played})
    assert client.get("/api/library/like-ids").json() == ["spotify:abc"]
    hist = client.get("/api/history?limit=5").json()
    assert [h["track"]["id"] for h in hist] == ["spotify:abc", "spotify:abc"]
    stored = hist[0]["track"]
    assert (stored["videoId"], stored["source"], stored["artist"]) == ("spotify:abc", "spotify", "Artist")
    assert client.get("/api/stats/overview?days=30").json()["tracks"][0]["streams"] == 2
