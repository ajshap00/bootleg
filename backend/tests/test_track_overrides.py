from conftest import track

from app import schemas as s
from app import unreleased
from app.routers import catalog

WAYNE = "UCO9zJy7HWrIS3ojB4Lr7Yqw"
UPLOADER = "UCaaaaaaaaaaaaaaaaaaaaaa"
LEAK = track("leak1234567", title="Leaked Song", artist="Some Uploader", source="youtube", artistId=UPLOADER)


def edit(client, track_id, **body):
    return client.put(f"/api/track-overrides/{track_id}", json=body)


def test_crud_and_reset(login, client):
    login()
    assert client.get("/api/track-overrides/leak1234567").json()["edited"] is False
    # Unknown track without the client's copy: nothing to keep as the original.
    assert edit(client, "leak1234567", title="X").status_code == 404
    r = edit(client, "leak1234567", track=LEAK, artist="Lil Wayne", artistIds=[WAYNE], explicit=True)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["edited"] and body["updatedBy"] == "alice" and body["artistIds"] == [WAYNE]
    assert body["track"]["artist"] == "Lil Wayne" and body["track"]["artistId"] == WAYNE and body["track"]["explicit"]
    assert body["original"]["artist"] == "Some Uploader" and body["title"] is None
    # Partial: only the fields sent change; "" clears one.
    body = edit(client, "leak1234567", title="Real Title").json()
    assert (body["title"], body["artist"], body["explicit"]) == ("Real Title", "Lil Wayne", True)
    body = edit(client, "leak1234567", explicit=None, title="").json()
    assert body["title"] is None and body["explicit"] is None and body["edited"]
    body = client.delete("/api/track-overrides/leak1234567").json()
    assert body["edited"] is False and body["track"]["artist"] == "Some Uploader" and body["track"]["artistId"] == UPLOADER


def test_validation(login, client):
    login()
    assert edit(client, "leak1234567", track=LEAK, artistIds=["nope"], artist="A").status_code == 422
    assert edit(client, "leak1234567", track=LEAK, artistIds=[WAYNE]).status_code == 422  # needs a name
    assert edit(client, "leak1234567", track=LEAK, title="x" * 301).status_code == 422
    assert edit(client, "leak1234567", track=track("other123456"), title="x").status_code == 422
    # Clearing every field removes the override.
    assert edit(client, "leak1234567", track=LEAK, title="T").json()["edited"]
    assert edit(client, "leak1234567", title=None).json()["edited"] is False
    # An artist some user saved counts as an artist key.
    client.put("/api/library/artists", json={"browseId": "MPLAkey", "name": "N", "artworkUrl": None, "subscribers": None})
    assert edit(client, "leak1234567", artist="N", artistIds=["MPLAkey"]).status_code == 200


def test_applied_to_playlist_history_likes_and_survives_round_trip(login, client):
    login()
    pid = client.post("/api/playlists", json={"name": "Mix", "tracks": [LEAK]}).json()["id"]
    edit(client, "leak1234567", artist="Lil Wayne", artistIds=[WAYNE], title="Real Title")
    entry = client.get(f"/api/playlists/{pid}").json()["entries"][0]["track"]
    assert (entry["artist"], entry["artistId"], entry["title"]) == ("Lil Wayne", WAYNE, "Real Title")
    # Clients send the Track back exactly as served: the stored original must not change.
    client.post("/api/history", json={"track": entry})
    client.put("/api/library/likes", json=entry)
    assert client.get("/api/history").json()[0]["track"]["artist"] == "Lil Wayne"
    assert client.get("/api/library/likes").json()[0]["title"] == "Real Title"
    client.delete("/api/track-overrides/leak1234567")
    for t in (client.get(f"/api/playlists/{pid}").json()["entries"][0]["track"],
              client.get("/api/history").json()[0]["track"], client.get("/api/library/likes").json()[0]):
        assert (t["artist"], t["artistId"], t["title"]) == ("Some Uploader", UPLOADER, "Leaked Song")


def test_applied_to_cached_search_without_mutating_it(login, client):
    login()
    catalog.search_cache.clear()
    leak = s.Track.model_validate(LEAK)
    catalog.search_cache.set("leaked", s.SearchResults(query="leaked", youtube=[leak], top=s.TopResult(type="track", track=leak)))
    edit(client, "leak1234567", track=LEAK, artist="Lil Wayne", artistIds=[WAYNE])
    body = client.get("/api/search", params={"q": "leaked"}).json()
    assert body["youtube"][0]["artist"] == "Lil Wayne" and body["top"]["track"]["artistId"] == WAYNE
    assert catalog.search_cache.get("leaked").youtube[0].artist == "Some Uploader"
    client.delete("/api/track-overrides/leak1234567")
    assert client.get("/api/search", params={"q": "leaked"}).json()["youtube"][0]["artist"] == "Some Uploader"
    catalog.search_cache.clear()


def test_stats_move_to_linked_artist(login, client):
    login()
    other = track("other123456", title="Other", artist="Some Uploader", source="youtube", artistId=UPLOADER)
    client.post("/api/history", json={"track": LEAK})
    client.post("/api/history", json={"track": other})
    edit(client, "leak1234567", artist="Lil Wayne", artistIds=[WAYNE])
    artists = {a["artistId"]: a for a in client.get("/api/stats/overview?days=30").json()["artists"]}
    assert artists[WAYNE]["name"] == "Lil Wayne" and artists[WAYNE]["streams"] == 1
    assert artists[UPLOADER]["streams"] == 1  # the uploader's other upload stays theirs
    wayne = client.get(f"/api/stats/artist/{WAYNE}?days=30").json()
    assert [t["track"]["id"] for t in wayne["tracks"]] == ["leak1234567"]
    client.delete("/api/track-overrides/leak1234567")
    artists = {a["artistId"]: a for a in client.get("/api/stats/overview?days=30").json()["artists"]}
    assert WAYNE not in artists and artists[UPLOADER]["streams"] == 2


def test_artist_unreleased_lists_linked_track(login, client, monkeypatch):
    login()
    catalog.unreleased_cache.clear()
    moved = s.Track.model_validate(track("moved123456", title="Moved", artist="Uploader", source="youtube", artistId=UPLOADER))

    async def fake(browse_id):
        return ([moved] if browse_id == UPLOADER else []), False

    monkeypatch.setattr(unreleased, "artist_unreleased", fake)
    edit(client, "leak1234567", track=LEAK, artist="Lil Wayne", artistIds=[WAYNE, "UCbbbbbbbbbbbbbbbbbbbbbb"])
    edit(client, "moved123456", track=moved.model_dump(by_alias=True), artist="Lil Wayne", artistIds=[WAYNE])
    got = client.get(f"/api/artist/{WAYNE}/unreleased").json()
    assert sorted(t["id"] for t in got["tracks"]) == ["leak1234567", "moved123456"]
    assert all(t["artist"] == "Lil Wayne" for t in got["tracks"])
    assert [t["id"] for t in client.get("/api/artist/UCbbbbbbbbbbbbbbbbbbbbbb/unreleased").json()["tracks"]] == ["leak1234567"]
    assert client.get(f"/api/artist/{UPLOADER}/unreleased").json()["tracks"] == []  # moved away
    client.delete("/api/track-overrides/leak1234567")
    client.delete("/api/track-overrides/moved123456")
    assert client.get(f"/api/artist/{WAYNE}/unreleased").json()["tracks"] == []
    assert [t["id"] for t in client.get(f"/api/artist/{UPLOADER}/unreleased").json()["tracks"]] == ["moved123456"]
    catalog.unreleased_cache.clear()
