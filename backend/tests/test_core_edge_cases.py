"""Regression tests: id reuse on re-accept, double-tap saves, login length caps, huge ids."""
import threading

import pytest
from sqlmodel import Session

from app import db, manage
from app.auth import create_user
from conftest import track


def _login(client, name):
    r = client.post("/api/auth/login", json={"username": name, "password": "pw-12345"})
    assert r.status_code == 200, r.text


def test_reaccept_after_deleting_copy_makes_fresh_copy(client, make_user):
    make_user("alice")
    make_user("bob")
    _login(client, "alice")
    pl = client.post("/api/playlists", json={"name": "Shared mix", "tracks": [track()]}).json()
    bob_id = next(u["id"] for u in client.get("/api/users").json() if u["username"] == "bob")
    share = client.post("/api/shares", json={"toUserId": bob_id, "kind": "playlist", "playlistId": pl["id"]}).json()
    client.post("/api/auth/logout")
    _login(client, "bob")
    copy = client.post(f"/api/shares/{share['id']}/accept").json()
    assert client.post(f"/api/shares/{share['id']}/accept").json()["id"] == copy["id"]
    client.delete(f"/api/playlists/{copy['id']}")
    gym = client.post("/api/playlists", json={"name": "Gym"}).json()  # SQLite reuses the freed id
    again = client.post(f"/api/shares/{share['id']}/accept").json()
    assert again["name"] == "Shared mix" and again["id"] != gym["id"] and len(again["entries"]) == 1
    assert client.get(f"/api/playlists/{gym['id']}").json()["name"] == "Gym"


@pytest.mark.parametrize("path,body", [
    ("/api/library/albums", {"browseId": "MPREb_x", "title": "A", "artist": "B"}),
    ("/api/library/artists", {"browseId": "UC_x", "name": "B"}),
])
def test_double_tap_save_is_idempotent_and_updates(login, client, path, body):
    login()
    assert client.put(path, json=body).status_code == 200
    assert client.put(path, json=body).status_code == 200
    changed = {**body, "title" if "albums" in path else "name": "Changed"}
    assert client.put(path, json=changed).status_code == 200
    rows = client.get(path).json()
    assert len(rows) == 1 and "Changed" in rows[0].values()


@pytest.mark.parametrize("path,body", [
    ("/api/library/albums", {"browseId": "MPREb_r", "title": "A", "artist": "B"}),
    ("/api/library/artists", {"browseId": "UC_r", "name": "B"}),
])
def test_concurrent_save_never_500(login, client, path, body):
    login()
    codes = []
    bar = threading.Barrier(6)

    def go():
        bar.wait()
        codes.append(client.put(path, json=body).status_code)

    ts = [threading.Thread(target=go) for _ in range(6)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert codes == [200] * 6
    assert len(client.get(path).json()) == 1


def test_cli_refuses_long_password(client, capsys):
    assert manage.main(["adduser", "carol", "--password", "p" * 300]) == 1
    assert "password" in capsys.readouterr().err
    assert manage.main(["adduser", "carol", "--password", "p" * 256]) == 0
    assert manage.main(["passwd", "carol", "--password", "p" * 257]) == 1
    r = client.post("/api/auth/login", json={"username": "carol", "password": "p" * 256})
    assert r.status_code == 200


def test_create_user_refuses_long_username(client):
    with Session(db.get_engine()) as session:
        with pytest.raises(Exception, match="username"):
            create_user(session, "u" * 65, "pw-12345")
        create_user(session, "u" * 64, "pw-12345")
    assert manage.main(["adduser", "v" * 70, "--password", "pw-12345"]) == 1
    _login(client, "u" * 64)


def test_huge_int_ids_are_404(login, client):
    login()
    big = 2**70
    calls = [
        ("GET", f"/api/playlists/{big}", None),
        ("POST", "/api/shares", {"toUserId": big, "kind": "track", "track": track()}),
        ("POST", f"/api/shares/{big}/seen", None),
        ("POST", "/api/shares", {"toUserId": 1, "kind": "playlist", "playlistId": big}),
    ]
    for method, path, body in calls:
        r = client.request(method, path, json=body)
        assert r.status_code in (400, 404), (path, r.status_code)
        assert set(r.json()) == {"error", "message"}
