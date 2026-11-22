import io

from conftest import track

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def names(pl):
    return [e["track"]["id"] for e in pl["entries"]]


def test_create_list_get_rename_delete(login, client):
    login()
    pl = client.post("/api/playlists", json={"name": "Road trip", "tracks": [track("a1111111111"), track("b2222222222")]}).json()
    assert pl["name"] == "Road trip" and pl["trackCount"] == 2 and names(pl) == ["a1111111111", "b2222222222"]
    assert [e["position"] for e in pl["entries"]] == [0, 1] and pl["duration"] == 400
    assert pl["coverUrl"] is None and len(pl["mosaic"]) == 2
    assert [p["id"] for p in client.get("/api/playlists").json()] == [pl["id"]]
    assert client.get(f"/api/playlists/{pl['id']}").json()["name"] == "Road trip"
    assert client.patch(f"/api/playlists/{pl['id']}", json={"name": "Renamed"}).json()["name"] == "Renamed"
    assert client.delete(f"/api/playlists/{pl['id']}").json() == {"ok": True}
    assert client.get(f"/api/playlists/{pl['id']}").status_code == 404


def test_add_at_position_remove_and_reorder(login, client):
    login()
    pid = client.post("/api/playlists", json={"name": "P", "tracks": [track("a1111111111"), track("c3333333333")]}).json()["id"]
    pl = client.post(f"/api/playlists/{pid}/tracks", json={"tracks": [track("b2222222222")], "position": 1}).json()
    assert names(pl) == ["a1111111111", "b2222222222", "c3333333333"]
    assert [e["position"] for e in pl["entries"]] == [0, 1, 2]
    entry_ids = [e["entryId"] for e in pl["entries"]]
    pl = client.put(f"/api/playlists/{pid}/order", json={"entryIds": list(reversed(entry_ids))}).json()
    assert names(pl) == ["c3333333333", "b2222222222", "a1111111111"]
    pl = client.delete(f"/api/playlists/{pid}/tracks/{pl['entries'][1]['entryId']}").json()
    assert names(pl) == ["c3333333333", "a1111111111"] and pl["trackCount"] == 2
    assert [e["position"] for e in pl["entries"]] == [0, 1]
    bad = client.put(f"/api/playlists/{pid}/order", json={"entryIds": [entry_ids[0]]})
    assert bad.status_code == 400


def test_same_track_can_appear_twice(login, client):
    login()
    pid = client.post("/api/playlists", json={"name": "P", "tracks": [track("a1111111111")]}).json()["id"]
    pl = client.post(f"/api/playlists/{pid}/tracks", json={"tracks": [track("a1111111111")]}).json()
    assert pl["trackCount"] == 2 and len({e["entryId"] for e in pl["entries"]}) == 2
    assert len(pl["mosaic"]) == 1  # distinct artwork only


def test_playlists_are_private_per_user(login, client, make_user):
    login("alice")
    pid = client.post("/api/playlists", json={"name": "Mine"}).json()["id"]
    make_user("bob")
    client.post("/api/auth/login", json={"username": "bob", "password": "pw-12345"})
    assert client.get(f"/api/playlists/{pid}").status_code == 404
    assert client.delete(f"/api/playlists/{pid}").status_code == 404
    assert client.get("/api/playlists").json() == []


def test_cover_upload_and_removal(login, client):
    login()
    pid = client.post("/api/playlists", json={"name": "P"}).json()["id"]
    r = client.post(f"/api/playlists/{pid}/cover", files={"file": ("c.png", io.BytesIO(PNG), "image/png")})
    assert r.status_code == 200
    url = r.json()["coverUrl"]
    assert url.startswith("/api/img/cover/") and url.endswith(".png")
    got = client.get(url)
    assert got.status_code == 200 and got.content == PNG
    assert client.delete(f"/api/playlists/{pid}/cover").json()["coverUrl"] is None
    assert client.get(url).status_code == 404


def test_cover_rejects_non_images_and_big_files(login, client):
    login()
    pid = client.post("/api/playlists", json={"name": "P"}).json()["id"]
    r = client.post(f"/api/playlists/{pid}/cover", files={"file": ("c.png", io.BytesIO(b"<html>"), "image/png")})
    assert r.status_code == 415
    big = PNG + b"0" * (5 * 1024 * 1024)
    r = client.post(f"/api/playlists/{pid}/cover", files={"file": ("c.png", io.BytesIO(big), "image/png")})
    assert r.status_code == 413


def test_cover_path_traversal_blocked(login, client):
    login()
    assert client.get("/api/img/cover/..%2F..%2Fetc%2Fpasswd").status_code == 404
