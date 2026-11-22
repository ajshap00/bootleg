def test_health_is_public(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["ok"] is True and "ytdlpVersion" in r.json()


def test_endpoints_require_session(client):
    for path in ["/api/auth/me", "/api/users", "/api/library/likes", "/api/playlists", "/api/stream/abc12345678", "/api/img?u=x"]:
        r = client.get(path)
        assert r.status_code == 401, path
        assert r.json()["error"] == "unauthorized" and r.json()["message"]


def test_login_sets_cookie_and_me_works(client, make_user):
    make_user("alice")
    r = client.post("/api/auth/login", json={"username": "alice", "password": "pw-12345"})
    assert r.status_code == 200
    assert r.json() == {"id": 1, "username": "alice", "isAdmin": True}
    cookie = r.headers["set-cookie"].lower()
    assert "bootleg_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert "max-age=31536000" in cookie and "secure" not in cookie
    assert client.get("/api/auth/me").json()["username"] == "alice"


def test_wrong_password_rejected(client, make_user):
    make_user("alice")
    r = client.post("/api/auth/login", json={"username": "alice", "password": "nope"})
    assert r.status_code == 401 and r.json()["error"] == "unauthorized"
    assert client.get("/api/auth/me").status_code == 401


def test_logout_invalidates_session(login, client):
    login()
    assert client.post("/api/auth/logout").json() == {"ok": True}
    assert client.get("/api/auth/me").status_code == 401


def test_first_user_admin_second_not(client, make_user):
    make_user("first")
    make_user("second")
    client.post("/api/auth/login", json={"username": "second", "password": "pw-12345"})
    me = client.get("/api/auth/me").json()
    assert me["isAdmin"] is False
    assert client.post("/api/admin/users", json={"username": "x", "password": "y"}).status_code == 403
    assert [u["username"] for u in client.get("/api/users").json()] == ["first", "second"]


def test_admin_creates_user(client, make_user):
    make_user("boss")
    client.post("/api/auth/login", json={"username": "boss", "password": "pw-12345"})
    r = client.post("/api/admin/users", json={"username": "newbie", "password": "pw"})
    assert r.status_code == 200 and r.json()["username"] == "newbie" and r.json()["isAdmin"] is False
    assert client.post("/api/admin/users", json={"username": "newbie", "password": "pw"}).status_code == 409


def test_validation_error_shape(client):
    r = client.post("/api/auth/login", json={"username": "a"})
    assert r.status_code == 422 and r.json()["error"] == "validation_error"


def test_unknown_api_path_is_json_404(client):
    r = client.get("/api/nope")
    assert r.status_code == 404 and r.json()["error"] == "not_found"
