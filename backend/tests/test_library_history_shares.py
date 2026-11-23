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
