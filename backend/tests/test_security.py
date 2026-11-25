"""Hardening: login throttles, session expiry, body/field limits, image proxy allowlist, Spotify
history import limits, artwork upload reaping and custom-album moves on a single edit."""
import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import func, select as sa_select
from sqlmodel import Session, select

from app import auth, db, manage
from app import schemas as s
from app import spotify_history as sh
from app import stream
from app.config import settings
from app.models import AlbumOverride, HistoryRow, SavedAlbum, SessionRow
from app.routers import track_overrides as tor
from conftest import track

PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64


def _login(client, name, password="pw-12345"):
    return client.post("/api/auth/login", json={"username": name, "password": password})


# ------------------------------------------------------------------ 1. login


def test_throttle_key_ignores_case_and_spaces(client, make_user):
    make_user("alice")
    for i in range(10):
        variant = [" alice", "ALICE ", "Alice", "alice"][i % 4]
        assert _login(client, variant, "wrong").status_code == 401
    # Every spelling hit the same (ip, user) bucket: even the right password waits now.
    assert _login(client, "aLiCe", "pw-12345").status_code == 429


def test_login_matches_username_case_insensitively(client, make_user):
    make_user("Alice")
    assert _login(client, "  alice ").json()["username"] == "Alice"
    with pytest.raises(Exception):
        make_user("ALICE")  # a case-only duplicate is refused


def test_per_ip_limit_across_usernames(client, make_user):
    make_user("alice")
    for i in range(auth.ip_throttle.limit):
        assert _login(client, f"user{i}", "x").status_code == 401
    assert _login(client, "alice").status_code == 429


def test_unknown_user_still_verifies_a_hash(client, monkeypatch):
    calls = []
    real = auth.verify_password
    monkeypatch.setattr(auth, "verify_password", lambda h, p: calls.append(h) or real(h, p))
    assert _login(client, "nobody", "x").status_code == 401
    assert len(calls) == 1 and calls[0].startswith("$argon2")


def test_verify_slots_cap_parallel_hashing(client, make_user, monkeypatch):
    make_user("alice")
    monkeypatch.setattr(auth, "_VERIFY_SLOTS", threading.BoundedSemaphore(1))
    monkeypatch.setattr(auth, "VERIFY_WAIT", 0.05)
    auth._VERIFY_SLOTS.acquire()  # the only slot is busy
    try:
        r = _login(client, "alice")
        assert r.status_code == 503
    finally:
        auth._VERIFY_SLOTS.release()
    assert _login(client, "alice").status_code == 200  # a busy answer was not counted as a failure


def test_throttle_evicts_stale_keys(monkeypatch):
    t = auth._Throttle(limit=3, window=10.0)
    clock = [1000.0]
    monkeypatch.setattr(auth.time, "monotonic", lambda: clock[0])
    for i in range(50):
        t.attempt(f"k{i}")
    clock[0] += 11
    t.attempt("fresh")
    assert list(t._fails) == ["fresh"]


# ------------------------------------------------------------------ 6. sessions


def _set_session_age(age: timedelta) -> None:
    with Session(db.get_engine()) as session:
        for row in session.exec(select(SessionRow)).all():
            row.created_at = datetime.now(timezone.utc) - age
            session.add(row)
        session.commit()


def _session_times() -> list[datetime]:
    with Session(db.get_engine()) as session:
        return [r.created_at for r in session.exec(select(SessionRow)).all()]


def test_session_expires_after_ttl(login, client):
    login()
    _set_session_age(auth.SESSION_TTL + timedelta(days=1))
    assert client.get("/api/auth/me").status_code == 401
    assert _session_times() == []  # the expired row is gone


def test_session_in_use_is_renewed_at_most_daily(login, client):
    login()
    _set_session_age(timedelta(days=170))
    assert client.get("/api/auth/me").status_code == 200
    renewed = _session_times()[0].replace(tzinfo=timezone.utc)
    assert datetime.now(timezone.utc) - renewed < timedelta(minutes=1)
    _set_session_age(timedelta(hours=5))
    client.get("/api/auth/me")
    kept = _session_times()[0].replace(tzinfo=timezone.utc)
    assert datetime.now(timezone.utc) - kept > timedelta(hours=4)  # not rewritten within a day


def test_login_prunes_expired_sessions(login, client, make_user):
    login()
    _set_session_age(auth.SESSION_TTL + timedelta(days=1))
    make_user("bob")
    assert _login(client, "bob").status_code == 200
    assert len(_session_times()) == 1  # only bob's new session


def test_manage_passwd_changes_password_and_ends_sessions(login, client, capsys):
    login()
    assert manage.main(["passwd", "ALICE", "--password", "new-pass-1"]) == 0
    assert client.get("/api/auth/me").status_code == 401
    assert _login(client, "alice", "pw-12345").status_code == 401
    assert _login(client, "alice", "new-pass-1").status_code == 200
    assert manage.main(["passwd", "nobody", "--password", "x"]) == 1


# ------------------------------------------------------------------ 3. body size and 4. field limits


def test_body_over_limit_refused_by_content_length(login, client):
    login()
    r = client.post("/api/playlists", content=b"x" * (25 * 1024 * 1024 + 1), headers={"content-type": "application/json"})
    assert r.status_code == 413 and r.json()["error"] == "payload_too_large"


def test_chunked_body_over_limit_refused_while_streaming(login, client, monkeypatch):
    login()
    from app import main

    monkeypatch.setattr(main, "MAX_BODY", 1000)

    def chunks():
        for _ in range(10):
            yield b"[" + b" " * 300

    r = client.put("/api/library/likes", content=chunks(), headers={"content-type": "application/json"})
    assert r.status_code == 413


def test_body_limits_per_route():
    from app import main

    assert main.body_limit("/api/connect/state") == 512 * 1024
    assert main.body_limit("/api/import/spotify-history") > main.MAX_BODY
    assert main.body_limit("/api/playlists") == main.MAX_BODY


def test_connect_body_cap_without_reading(login, client):
    login()
    r = client.put("/api/connect/state", content=b"{" + b" " * (600 * 1024), headers={"content-type": "application/json"})
    assert r.status_code == 413


def test_long_path_refused(login, client):
    login()
    assert client.put("/api/resume/" + "a" * 300, json={"position": 1}).status_code == 414
    assert client.delete("/api/library/likes/" + "a" * 300).status_code == 414
    assert client.get("/api/x/" + "a" * 5000).status_code == 414


def test_track_field_limits(login, client):
    login()
    assert client.put("/api/library/likes", json=track(title="t" * 1001)).status_code == 422
    assert client.put("/api/library/likes", json=track(video_id="v" * 201)).status_code == 422
    assert client.put("/api/library/likes", json=track(title="t" * 300)).status_code == 200


def test_share_message_limit(login, client, make_user):
    login()
    make_user("bob")
    body = {"toUserId": 2, "kind": "track", "track": track(), "message": "m" * 1001}
    assert client.post("/api/shares", json=body).status_code == 422
    body["message"] = "hi"
    assert client.post("/api/shares", json=body).status_code == 200


# ------------------------------------------------------------------ 9. client artwork always proxied


def test_client_artwork_is_served_through_the_proxy(login, client):
    login()
    raw = "https://evil.example/pixel.gif"
    assert client.put("/api/library/likes", json=track("abc12345678", art=raw)).status_code == 200
    served = client.get("/api/library/likes").json()[0]["artworkUrl"]
    assert served == s.proxy_url(raw)  # never the bare external URL; the proxy's allowlist refuses it
    assert client.get(served).status_code == 400
    assert s.Track.model_validate(track(art="javascript:alert(1)")).artwork_url is None
    for sneaky in ("//evil.example/x.jpg", "/\t/evil.example/x", "/\n/evil.example/x", "/\\evil.example/x"):
        assert s.Track.model_validate(track(art=sneaky)).artwork_url is None, sneaky
    kept = "/api/img/cover/art-0011.png"
    assert s.Track.model_validate(track(art=kept)).artwork_url == kept


# ------------------------------------------------------------------ 5/8. image proxy


@pytest.mark.parametrize("url,ok", [
    ("https://i.ytimg.com/vi/x/hq.jpg", True),
    ("https://lh3.googleusercontent.com/a=w544", True),
    ("https://yt3.googleusercontent.com/a", True),
    ("https://yt3.ggpht.com/a", True),
    ("https://i1.sndcdn.com/artworks-x-t500x500.jpg", True),
    ("https://images.genius.com/a.jpg", True),
    ("https://i.scdn.co/image/ab67", True),
    ("https://is1-ssl.mzstatic.com/image/thumb/x.jpg", True),
    ("https://coverartarchive.org/release-group/x/front-250", True),
    ("https://i9.ytimg.com/vi/x/hq.jpg", True),
    ("https://lh7.googleusercontent.com/a", True),
    ("https://yt12.googleusercontent.com/a", True),
    ("https://yt3.ggpht.com/a", True),
    ("https://a1.ggpht.com/a", True),
    ("https://a1.sndcdn.com/x.jpg", True),
    ("https://image-cdn-xy.spotifycdn.com/x", True),
    ("https://thisis-images.spotifycdn.com/x", True),
    ("https://mosaic.scdn.co/640/x", True),
    ("https://is5-ssl.mzstatic.com/x.jpg", True),
    ("https://a5.mzstatic.com/x.jpg", True),
    ("https://ytimg.com.evil.example/x.jpg", False),
    ("https://evilytimg.com/x.jpg", False),
    ("https://xlh3.googleusercontent.com/a", False),
    ("https://lh3.bc.googleusercontent.com/a", False),
    ("https://googleusercontent.com/a", False),
    ("https://lh.googleusercontent.com/a", False),
    ("https://evil.bc.googleusercontent.com/x.jpg", False),
    ("https://1.2.3.4.bc.googleusercontent.com/x.jpg", False),
    ("https://storage.googleapis.com.googleusercontent.com/x", False),
    ("https://genius.com/x.jpg", False),
    ("https://i.ytimg.com:8443/vi/x/hq.jpg", False),
    ("https://i.ytimg.com:99999/x", False),
    ("ftp://i.ytimg.com/x", False),
    ("https://[::1/x", False),
    ("https://www.gstatic.com/youtube/media/ytm/images/artist_avatar@1200.png?sqp=CPLw1tgF&rs=ALLJMc", True),
    ("https://www.gstatic.com/images/branding/x.png", False),
    ("https://www.gstatic.com/youtube/../images/x.png", False),
    ("https://www.gstatic.com/youtube/%2e%2e/images/x.png", False),
    ("https://evil.gstatic.com/youtube/x.png", False),
    ("https://gstatic.com/youtube/x.png", False),
    ("https://www.gstatic.com.evil.com/youtube/x.png", False),
    ("https://www.gstatic.com@evil.com/youtube/x.png", False),
    ("https://www.gstatic.com:8443/youtube/x.png", False),
])
def test_image_host_allowlist(url, ok):
    assert stream.host_allowed(url) is ok


def _img_client(client, handler):
    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_archive_org_only_as_redirect_hop():
    hops = stream.IMG_HOSTS + stream.IMG_REDIRECT_HOSTS
    assert stream.host_allowed("https://archive.org/download/mbid-x/x.jpg", hops)
    assert stream.host_allowed("https://ia800.us.archive.org/x.jpg", hops)
    assert not stream.host_allowed("https://archive.org/download/mbid-x/x.jpg")


def test_cover_art_archive_two_hop_redirect(login, client):
    login()

    def handler(request):
        host = request.url.host
        if host == "coverartarchive.org":
            return httpx.Response(307, headers={"location": "https://archive.org/download/mbid-x/x-250.jpg"})
        if host == "archive.org":
            return httpx.Response(302, headers={"location": "https://ia800.us.archive.org/x-250.jpg"})
        return httpx.Response(200, content=b"\xff\xd8\xff", headers={"content-type": "image/jpeg"})

    _img_client(client, handler)
    r = client.get("/api/img", params={"u": "https://coverartarchive.org/release-group/x/front-250"})
    assert r.status_code == 200 and r.content == b"\xff\xd8\xff"


def test_crafted_url_is_400_not_500(login, client):
    login()
    assert client.get("/api/img", params={"u": "https://[::1/x"}).status_code == 400


def test_image_over_cap_refused(login, client, monkeypatch):
    login()
    monkeypatch.setattr(stream, "IMG_MAX_BYTES", 100)
    _img_client(client, lambda r: httpx.Response(200, content=b"\xff" * 500, headers={"content-type": "image/jpeg"}))
    r = client.get("/api/img", params={"u": "https://i.ytimg.com/vi/big/hq.jpg"})
    assert r.status_code == 502


def test_image_fetch_error_is_generic(login, client):
    login()

    def boom(request):
        raise httpx.ConnectError("secret-internal-host:1234 refused")

    _img_client(client, boom)
    r = client.get("/api/img", params={"u": "https://i.ytimg.com/vi/err/hq.jpg"})
    assert r.status_code == 502 and r.json()["message"] == "image fetch failed"


def test_image_redirect_to_disallowed_host_refused(login, client):
    login()
    _img_client(client, lambda r: httpx.Response(302, headers={"location": "https://x.bc.googleusercontent.com/a.jpg"}))
    assert client.get("/api/img", params={"u": "https://coverartarchive.org/release-group/x/front-250"}).status_code == 400


# ------------------------------------------------------------------ 2. Spotify history import


def _short(title, artist, at):
    return {"endTime": at.strftime("%Y-%m-%d %H:%M"), "artistName": artist, "trackName": title, "msPlayed": 200_000}


def _ext(title, artist, at):
    return {"ts": at.strftime("%Y-%m-%dT%H:%M:%SZ"), "ms_played": 200_000, "master_metadata_track_name": title,
            "master_metadata_album_artist_name": artist, "master_metadata_album_album_name": "A",
            "spotify_track_uri": "spotify:track:AbCdEfGh1234"}


def _upload(client, name, rows):
    return client.post("/api/import/spotify-history",
                       files=[("files", (name, json.dumps(rows).encode(), "application/json"))])


def test_history_file_over_per_file_cap(login, client, monkeypatch):
    login()
    monkeypatch.setattr(sh, "MAX_FILE", 100)
    r = _upload(client, "StreamingHistory_music_0.json", [_short("S" * 200, "A", datetime.now(timezone.utc))])
    assert r.status_code == 413 and "each history file" in r.json()["message"]


def test_only_one_history_import_at_a_time(login, client):
    login()
    assert sh._import_lock.acquire(blocking=False)
    try:
        r = _upload(client, "StreamingHistory_music_0.json", [_short("S", "A", datetime.now(timezone.utc))])
        assert r.status_code == 409 and "another Spotify history import" in r.json()["message"]
    finally:
        sh._import_lock.release()


def _count(source):
    with Session(db.get_engine()) as session:
        return session.execute(sa_select(func.count()).select_from(HistoryRow).where(HistoryRow.source == source)).scalar_one()


def test_failed_extended_import_keeps_account_data_plays(login, client, monkeypatch):
    login()
    at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=1)
    assert _upload(client, "StreamingHistory_music_0.json", [_short("S", "A", at)]).status_code == 200
    assert _count(sh.SHORT) == 1
    real = sh.insert

    def failing(table):
        if table is HistoryRow:
            raise RuntimeError("disk full")
        return real(table)

    monkeypatch.setattr(sh, "insert", failing)
    rows = [_ext("S", "A", at - timedelta(minutes=5)), _ext("S", "A", at + timedelta(minutes=5))]
    with pytest.raises(RuntimeError):
        _upload(client, "Streaming_History_Audio_0.json", rows)
    assert _count(sh.SHORT) == 1  # nothing was deleted before the replacements were stored
    monkeypatch.setattr(sh, "insert", real)
    assert _upload(client, "Streaming_History_Audio_0.json", rows).status_code == 200
    assert _count(sh.SHORT) == 0 and _count(sh.EXTENDED) == 2


# ------------------------------------------------------------------ 7. artwork uploads


def test_reaper_deletes_only_old_unreferenced_uploads(login, client):
    login()
    covers = settings.covers_dir
    covers.mkdir(parents=True, exist_ok=True)
    url = client.post("/api/track-overrides/artwork/upload", files={"file": ("x.png", PNG, "image/png")}).json()["url"]
    used = covers / url.rsplit("/", 1)[1]
    t = track("reap1111111")
    assert client.put(f"/api/track-overrides/{t['id']}", json={"track": t, "artworkUrl": url}).status_code == 200
    orphan = covers / "art-00000000deadbeef.png"
    fresh = covers / "art-00000000cafef00d.png"
    playlist_cover = covers / "7-abcdef123456.png"
    for p in (orphan, fresh, playlist_cover):
        p.write_bytes(PNG)
    old = time.time() - 2 * tor.UPLOAD_GRACE
    for p in (orphan, used, playlist_cover):
        os.utime(p, (old, old))
    assert tor.reap_uploads() >= 1
    assert not orphan.exists()
    assert used.exists() and fresh.exists() and playlist_cover.exists()
    fresh.unlink()
    playlist_cover.unlink()


LEAK1 = track("mova1111111", title="One", artist="Up", source="youtube")


def _edit(client, t, **body):
    r = client.put(f"/api/track-overrides/{t['id']}", json={"track": t, **body})
    assert r.status_code == 200, r.text
    return r.json()


def test_single_edit_moving_last_song_takes_album_art_and_saves_along(login, client):
    login()
    old = _edit(client, LEAK1, artist="Up", album="Solo Leaks")["track"]["albumId"]
    art = "https://i.ytimg.com/vi/mova1111111/hq.jpg"
    assert client.put(f"/api/track-overrides/album-art/{old}", json={"artworkUrl": art}).status_code == 200
    client.put("/api/library/albums", json={"browseId": old, "title": "Solo Leaks", "artist": "Up", "kind": "album"})
    new = _edit(client, LEAK1, album="Solo Leaks Deluxe")["track"]["albumId"]
    assert new != old
    with Session(db.get_engine()) as session:
        assert session.get(AlbumOverride, old) is None
        assert session.get(AlbumOverride, new).artwork_url == s.proxy_url(art)
        assert [r.browse_id for r in session.exec(select(SavedAlbum)).all()] == [new]


def test_move_onto_album_with_own_art_drops_old_override(login, client):
    login()
    other = track("movb2222222", title="Two", artist="Up", source="youtube")
    target = _edit(client, other, album="Target")["track"]["albumId"]
    client.put(f"/api/track-overrides/album-art/{target}", json={"artworkUrl": "https://i.ytimg.com/vi/t/hq.jpg"})
    old = _edit(client, LEAK1, album="Source")["track"]["albumId"]
    client.put(f"/api/track-overrides/album-art/{old}", json={"artworkUrl": "https://i.ytimg.com/vi/s/hq.jpg"})
    _edit(client, LEAK1, album="Target")
    with Session(db.get_engine()) as session:
        assert session.get(AlbumOverride, old) is None  # no orphan row left behind
        assert session.get(AlbumOverride, target).artwork_url == s.proxy_url("https://i.ytimg.com/vi/t/hq.jpg")
