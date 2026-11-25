
from conftest import track

from app import schemas as s
from app import youtube_service
from app.spotify_match import CsvRow, parse_exportify, rank, score_match


def mk(title, artist, duration):
    return s.Track(id="x", video_id="x", source="ytmusic", title=title, original_title=title, artist=artist, duration=duration)


def test_spotify_scoring():
    row = CsvRow("Lollipop (feat. Static Major)", "Lil Wayne", None, 299)
    good = score_match(row, mk("Lollipop", "Lil Wayne, Static Major", 300))
    wrong_len = score_match(row, mk("Lollipop", "Lil Wayne", 340))
    other = score_match(row, mk("Something Else", "Someone", 299))
    assert good >= 0.9 and wrong_len < 0.7 <= good and other < 0.5
    assert rank(row, [mk("Other", "Z", 10), mk("Lollipop", "Lil Wayne", 299)])[0][0].title == "Lollipop"


def test_parse_exportify_csv():
    raw = "﻿Track Name,Artist Name(s),Album Name,Duration (ms)\nA Milli,Lil Wayne,Tha Carter III,221000\n,,,\n".encode()
    rows = parse_exportify(raw)
    assert len(rows) == 1 and rows[0].duration == 221 and rows[0].artist == "Lil Wayne"


def test_spotify_import_endpoint(login, client, monkeypatch):
    login()

    async def fake_search(q):
        return [mk("A Milli", "Lil Wayne", 221)]

    async def nothing(*_):
        return []

    monkeypatch.setattr(youtube_service, "search_songs", fake_search)
    monkeypatch.setattr(youtube_service, "search_videos", nothing)
    monkeypatch.setattr(youtube_service, "search_youtube", nothing)
    csv = b"Track Name,Artist Name(s),Duration (ms)\nA Milli,Lil Wayne,221000\nNo Match Song,Nobody,100000\n"
    r = client.post("/api/import/spotify", files={"file": ("My Likes.csv", csv, "text/csv")})
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "My Likes" and len(body["matches"]) == 2
    first = body["matches"][0]
    assert first["needsReview"] is False and first["confidence"] >= 0.7 and first["match"]["title"] == "A Milli"
    assert body["matches"][1]["needsReview"] is True
    pl = client.post("/api/import/spotify/commit", json={"name": "My Likes", "tracks": [first["match"]]}).json()
    assert pl["trackCount"] == 1


def test_mixtape_detection_edit_and_reset(login, client, monkeypatch):
    login()
    info = s.VideoInfo(
        video_id="vid12345678", title="Lil Wayne - Dedication 2 (Full Mixtape)", channel="DJ Drama", duration=600,
        description="Tracklist\n0:00 Intro\n3:00 Lil Wayne - Song Two\n6:30 Three", thumbnail="https://i.ytimg.com/vi/vid12345678/maxresdefault.jpg",
    )

    async def fake_info(video_id):
        return info

    monkeypatch.setattr(youtube_service, "video_info", fake_info)
    from app.routers import mixtape

    mixtape.info_cache.clear()
    m = client.get("/api/mixtape/vid12345678").json()
    assert m["source"] == "description" and len(m["entries"]) == 3
    assert m["title"] == "Dedication 2 (Full Mixtape)" and m["artist"] == "Lil Wayne"
    assert [t["id"] for t in m["tracks"]] == ["vid12345678@0", "vid12345678@180", "vid12345678@390"]
    assert m["tracks"][2]["segmentEnd"] == 600 and m["tracks"][1]["artist"] == "Lil Wayne"
    put = client.put("/api/mixtape/vid12345678", json={"entries": [{"title": "One", "start": 0}, {"title": "Two", "start": 100}]}).json()
    assert put["source"] == "manual" and len(put["tracks"]) == 2
    assert client.get("/api/mixtape/vid12345678").json()["source"] == "manual"
    assert client.put("/api/mixtape/vid12345678", json={"entries": [{"title": "A", "start": 5}, {"title": "B", "start": 5}]}).status_code == 400
    assert client.delete("/api/mixtape/vid12345678").json()["source"] == "description"


def test_mixtape_chapters_win_over_description(login, client, monkeypatch):
    login()
    info = s.VideoInfo(
        video_id="chap1234567", title="Tape", channel="C", duration=300, description="0:00 x\n1:00 y",
        chapters=[s.MixtapeEntry(title="Ch1", start=0), s.MixtapeEntry(title="Ch2", start=100)],
    )

    async def fake_info(video_id):
        return info

    monkeypatch.setattr(youtube_service, "video_info", fake_info)
    from app.routers import mixtape

    mixtape.info_cache.clear()
    m = client.get("/api/mixtape/chap1234567").json()
    assert m["source"] == "chapters" and [e["title"] for e in m["entries"]] == ["Ch1", "Ch2"]


def test_mixtape_none_source(login, client, monkeypatch):
    login()

    async def fake_info(video_id):
        return s.VideoInfo(video_id=video_id, title="Song", channel="C", duration=200, description="nothing")

    monkeypatch.setattr(youtube_service, "video_info", fake_info)
    from app.routers import mixtape

    mixtape.info_cache.clear()
    m = client.get("/api/mixtape/none1234567").json()
    assert m["source"] == "none" and m["entries"] == [] and m["tracks"] == []


def test_wire_shape_matches_types_ts(login, client, monkeypatch):
    """Top-level keys of Track and search results match frontend/src/api/types.ts."""
    login()
    t = client.post("/api/playlists", json={"name": "P", "tracks": [track("a1111111111")]}).json()["entries"][0]["track"]
    assert set(t) >= {"id", "videoId", "source", "title", "originalTitle", "artist", "duration", "artworkUrl", "labels"}
    assert set(s.SearchResults(query="q").model_dump(by_alias=True)) == {"query", "top", "songs", "albums", "artists", "playlists", "youtube", "degraded", "spotify", "artistGenres"}
    top = s.TopResult(type="track", track=mk("a", "b", 1)).model_dump(by_alias=True)
    assert set(top) == {"type", "track"}
    pl = client.get("/api/playlists").json()[0]
    assert set(pl) == {"id", "name", "trackCount", "coverUrl", "mosaic", "updatedAt"}
    assert pl["updatedAt"].endswith("Z")


def test_youtube_playlist_url_parsing():
    from app.routers.imports import playlist_id_from_url

    assert playlist_id_from_url("https://music.youtube.com/playlist?list=PLabc123456789") == "PLabc123456789"
    assert playlist_id_from_url("https://www.youtube.com/watch?v=x&list=PLzzz123456789") == "PLzzz123456789"
    assert playlist_id_from_url("https://example.com/?list=PL1") is None
    assert playlist_id_from_url("nonsense") is None


def test_spa_fallback_and_api_never_falls_back(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app import main

    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>app</html>")
    (dist / "assets" / "a.js").write_text("js")
    monkeypatch.setattr(main, "settings", main.settings.__class__(**{**main.settings.__dict__, "frontend_dist": dist}))
    with TestClient(main.create_app()) as c:
        assert c.get("/library/liked").text == "<html>app</html>"
        assert c.get("/").text == "<html>app</html>"
        assert c.get("/assets/a.js").text == "js"
        assert "immutable" in c.get("/assets/a.js").headers["cache-control"]
        assert c.get("/../../etc/passwd").text == "<html>app</html>"
        r = c.get("/api/does-not-exist")
        assert r.status_code == 404 and r.json()["error"] == "not_found"
