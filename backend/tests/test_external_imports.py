"""Imports from other services: SoundCloud sets, Google Takeout (YouTube playlists and watch history),
Apple Music (playlist exports and play activity). No network: lookups and searches are mocked."""
import asyncio
import io
import json
import zipfile
from pathlib import Path

import pytest

from app import external_imports as xi
from app import schemas as s
from app import soundcloud_service as sc
from app import spotify_history as sh
from app import youtube_service as yt
from app.routers import imports as im

FIX = Path(__file__).parent / "fixtures" / "imports"


def fixture(name: str) -> bytes:
    return (FIX / name).read_bytes()


def mk(title, artist, duration, vid, source="ytmusic", original=None):
    return s.Track(id=vid, video_id=vid, source=source, title=title, original_title=original or title,
                   artist=artist, duration=duration)


def zipped(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


@pytest.fixture
def matcher(monkeypatch):
    """`match_row` answers from a dict keyed by (title, artist); records the rows asked."""
    asked: list = []
    answers: dict = {}

    async def match(row, mode="full"):
        asked.append(row)
        hit = answers.get((row.title, row.artist))
        return im.MatchResult(hit, 1.0 if hit else 0.0, [])

    monkeypatch.setattr(im, "match_row", match)
    return asked, answers


# ---------------------------------------------------------------- Takeout playlists


def test_takeout_playlist_parsing_both_layouts():
    assert xi.parse_takeout_playlist(fixture("Road trip-videos.csv")) == ["creep000001", "video000001", "gone0000001"]
    assert xi.parse_takeout_playlist(fixture("Old mix.csv")) == ["creep000001"]  # metadata block skipped
    assert xi.parse_takeout_playlist(fixture("playlists.csv")) is None
    assert xi.takeout_playlist_name("Road trip-videos.csv") == "Road trip"
    assert xi.takeout_playlist_name("Old mix.csv") == "Old mix"


def test_takeout_playlists_endpoint(login, matcher, monkeypatch):
    client = login()
    _, answers = matcher
    creep = mk("Creep", "Radiohead", 239, "creep000001")
    video = mk("Psycho Killer", "Talking Heads", 268, "video000001", source="youtube")
    song = mk("Psycho Killer", "Talking Heads", 266, "song0000001")
    answers[("Psycho Killer", "Talking Heads")] = song
    looked: list[str] = []

    async def item(vid):
        looked.append(vid)
        if vid == "creep000001":
            return yt.ImportItem(creep, "Creep", "Radiohead", 239, True, False)
        if vid == "video000001":
            return yt.ImportItem(video, "Psycho Killer", "Talking Heads", 268, False, False)
        return None

    monkeypatch.setattr(yt, "video_item", item)
    r = client.post("/api/import/youtube-playlists", files=[
        ("files", ("Road trip-videos.csv", fixture("Road trip-videos.csv"), "text/csv")),
        ("files", ("playlists.csv", fixture("playlists.csv"), "text/csv")),
        ("files", ("Old mix.csv", fixture("Old mix.csv"), "text/csv")),
    ])
    assert r.status_code == 200, r.text
    body = r.json()
    assert [p["name"] for p in body] == ["Road trip", "Old mix"]
    rep = body[0]["report"]
    assert (rep["kept"], rep["upgraded"], rep["missing"]) == (1, 1, 1)
    assert rep["missingTitles"] == ["gone0000001"]
    assert [e["track"]["videoId"] for e in body[0]["entries"]] == ["creep000001", "song0000001"]
    assert sorted(looked) == ["creep000001", "creep000001", "gone0000001", "video000001"]


def test_takeout_playlists_rejects_files_without_videos(login):
    client = login()
    r = client.post("/api/import/youtube-playlists",
                    files=[("files", ("playlists.csv", fixture("playlists.csv"), "text/csv"))])
    assert r.status_code == 400


# ---------------------------------------------------------------- SoundCloud


def sc_raw(tid, title, playable=True):
    tc = [{"url": f"https://api/x/{tid}", "preset": "mp3_0_0", "snipped": False,
           "format": {"protocol": "progressive", "mime_type": "audio/mpeg"}}] if playable else []
    return {"kind": "track", "id": tid, "title": title, "duration": 200000, "user": {"username": "dj"},
            "media": {"transcodings": tc}}


def test_resolve_set_keeps_order_and_reports_unplayable(monkeypatch):
    calls = []

    async def api(path, **params):
        calls.append((path, params))
        if path == "/resolve":
            return {"kind": "playlist", "title": "Late night", "set_type": "",
                    "tracks": [sc_raw(1, "One"), {"id": 2}, {"id": 3}]}
        assert path == "/tracks" and params["ids"] == "2,3"
        return [sc_raw(3, "Three", playable=False), sc_raw(2, "Two")]

    async def attribute(tracks, evidence):
        return tracks

    monkeypatch.setattr(sc, "_api", api)
    monkeypatch.setattr(sc.attribution, "attribute", attribute)
    title, tracks, missing = asyncio.run(sc.resolve_set("https://soundcloud.com/dj/sets/late-night"))
    assert title == "Late night" and [t.video_id for t in tracks] == ["sc:1", "sc:2"]
    assert missing == ["Three"] and all(t.album is None for t in tracks)


def test_soundcloud_endpoint(login, monkeypatch):
    client = login()
    seen = []

    async def resolve(url):
        seen.append(url)
        return "Late night", [mk("One", "dj", 200, "sc:1", source="soundcloud")], ["Three"]

    monkeypatch.setattr(sc, "resolve_set", resolve)
    r = client.post("/api/import/soundcloud", json={"url": "soundcloud.com/dj/sets/late-night/?si=abc"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "Late night" and body["report"]["kept"] == 1
    assert body["report"]["missing"] == 1 and body["report"]["missingTitles"] == ["Three"]
    assert seen == ["https://soundcloud.com/dj/sets/late-night"]
    assert client.post("/api/import/soundcloud", json={"url": "https://soundcloud.com/dj"}).status_code == 400
    assert client.post("/api/import/soundcloud", json={"url": "https://example.com/a/sets/b"}).status_code == 400

    async def gone(url):
        raise sc.SoundCloudError("SoundCloud item not found")

    monkeypatch.setattr(sc, "resolve_set", gone)
    assert client.post("/api/import/soundcloud", json={"url": "https://soundcloud.com/dj/sets/x"}).status_code == 404


# ---------------------------------------------------------------- YouTube watch history


def upload(client, path, *files):
    return client.post(path, files=[("files", (n, d, "application/octet-stream")) for n, d in files])


def test_watch_history_parsing_music_only():
    parsed = xi.parse_watch_blobs([("watch-history.json", fixture("watch-history.json"))])
    assert [p.track_id for p in parsed.plays] == ["creep000001", "video000001", "creep000001"]
    assert parsed.other == 3  # plain YouTube, removed video, ad
    first, second = parsed.plays[0], parsed.plays[1]
    assert (first.title, first.artist, first.source, first.seconds) == ("Creep", "Radiohead", "youtube", None)
    assert (second.title, second.artist) == ("Psycho Killer", "Talking Heads")
    assert first.stream and first.played_at.tzinfo is not None


def test_watch_history_endpoint_dedupe_zip_and_undo(login):
    client = login()
    r = upload(client, "/api/import/youtube-history", ("watch-history.json", fixture("watch-history.json")))
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["playsImported"], body["tracks"], body["skippedOther"]) == (3, 2, 3)
    hist = client.get("/api/history").json()
    assert len(hist) == 3 and {h["track"]["videoId"] for h in hist} == {"creep000001", "video000001"}
    # The Takeout zip, again: nothing new.
    z = zipped({"Takeout/YouTube and YouTube Music/history/watch-history.json": fixture("watch-history.json"),
                "Takeout/YouTube and YouTube Music/history/search-history.json": b"[]"})
    again = upload(client, "/api/import/youtube-history", ("takeout-001.zip", z)).json()
    assert again["playsImported"] == 0 and again["duplicates"] == 3
    # Undo removes only this source.
    sp = [{"ts": "2024-05-03T10:00:00Z", "ms_played": 200000, "master_metadata_track_name": "Song",
           "master_metadata_album_artist_name": "Artist", "spotify_track_uri": "spotify:track:abcdefgh1234"}]
    assert upload(client, "/api/import/spotify-history", ("Streaming_History_Audio_1.json", json.dumps(sp).encode())).status_code == 200
    assert client.delete("/api/import/youtube-history").json() == {"removed": 3}
    assert len(client.get("/api/history").json()) == 1


def test_watch_history_html_and_empty_rejected(login):
    client = login()
    assert upload(client, "/api/import/youtube-history", ("watch-history.html", b"<html></html>")).status_code == 400
    assert upload(client, "/api/import/youtube-history", ("watch-history.json", b"[]")).status_code == 400


# ---------------------------------------------------------------- Apple Music playlists


APPLE_TXT = (
    "Name\tArtist\tComposer\tAlbum\tGrouping\tGenre\tSize\tTime\r"
    "Teardrop\tMassive Attack\t\tMezzanine\t\tTrip-Hop\t1\t330\r"
    "Glory Box\tPortishead\t\tDummy\t\tTrip-Hop\t1\t5:06\r"
    "\t\t\t\t\t\t\t\r"
)


@pytest.mark.parametrize("raw", [APPLE_TXT.encode("utf-16"), APPLE_TXT.encode("utf-8"), APPLE_TXT.encode("utf-16-le")])
def test_apple_text_export_parsing(raw):
    name, rows = xi.parse_apple_playlist(raw)
    assert name is None
    assert [(r.title, r.artist, r.album, r.duration) for r in rows] == [
        ("Teardrop", "Massive Attack", "Mezzanine", 330.0), ("Glory Box", "Portishead", "Dummy", 306.0)]


def test_apple_xml_export_parsing():
    name, rows = xi.parse_apple_playlist(fixture("Chill.xml"))
    assert name == "Chill evening"
    assert [(r.title, r.artist, r.duration) for r in rows] == [("Glory Box", "Portishead", 306.0),
                                                                ("Teardrop", "Massive Attack", 330.0)]


def test_apple_preview_and_commit(login, matcher):
    client = login()
    asked, answers = matcher
    answers[("Teardrop", "Massive Attack")] = mk("Teardrop", "Massive Attack", 330, "tear0000001")
    r = client.post("/api/import/apple", files={"file": ("Chill.txt", APPLE_TXT.encode("utf-16"), "text/plain")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "Chill" and len(body["matches"]) == 2
    assert body["matches"][0]["match"]["videoId"] == "tear0000001" and not body["matches"][0]["needsReview"]
    assert body["matches"][1]["match"] is None and body["matches"][1]["needsReview"]
    xml = client.post("/api/import/apple", files={"file": ("x.xml", fixture("Chill.xml"), "text/xml")}).json()
    assert xml["name"] == "Chill evening"
    assert client.post("/api/import/apple", files={"file": ("x.txt", b"hello", "text/plain")}).status_code == 400
    c = client.post("/api/import/spotify/commit", json={"name": body["name"], "tracks": [body["matches"][0]["match"]]})
    assert c.status_code == 200 and c.json()["trackCount"] == 1


# ---------------------------------------------------------------- Apple Music play activity


def test_apple_activity_parsing():
    parsed = sh.Parsed([])
    xi.parse_apple_activity(fixture("Apple Music Play Activity.csv"), parsed)
    plays = parsed.plays
    assert [(p.title, p.end_reason, p.stream) for p in plays] == [
        ("Paranoid Android", "finished", True), ("Karma Police", "skipped", False), ("Paranoid Android", "finished", True)]
    assert parsed.short == 1  # Lucky: 20 s, paused
    assert parsed.other == 3  # PLAY_START row, video, row without a song
    assert plays[0].track_id == sh._hash_id("Radiohead", "Paranoid Android") and plays[0].album == "OK Computer"
    assert plays[0].marker == xi.APPLE_MARKER


def test_apple_history_endpoint_zip_overlap_and_undo(login):
    client = login()
    # A Spotify Extended import covering the same days must not swallow the Apple plays.
    sp = [{"ts": t, "ms_played": 200000, "master_metadata_track_name": "Song", "master_metadata_album_artist_name": "Artist",
           "spotify_track_uri": "spotify:track:abcdefgh1234"} for t in ("2023-01-01T00:00:00Z", "2023-03-01T00:00:00Z")]
    assert upload(client, "/api/import/spotify-history", ("Streaming_History_Audio_1.json", json.dumps(sp).encode())).json()["playsImported"] == 2
    inner = zipped({"Apple Music Activity/Apple Music Play Activity.csv": fixture("Apple Music Play Activity.csv")})
    outer = zipped({"Apple_Media_Services/Apple Media Services information.zip": inner, "readme.txt": b"hi"})
    r = upload(client, "/api/import/apple-history", ("Apple_Media_Services.zip", outer))
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["playsImported"], body["skipsAdded"], body["playsSkippedShort"], body["duplicates"]) == (1, 1, 1, 1)
    hist = client.get("/api/history").json()
    apple = [h for h in hist if h["track"]["title"] in ("Paranoid Android", "Karma Police")]
    assert len(apple) == 1 and apple[0]["track"]["source"] == "spotify"  # the skip is not listed
    assert apple[0]["track"]["id"].startswith("spotify:h:")
    again = upload(client, "/api/import/apple-history", ("Apple Music Play Activity.csv", fixture("Apple Music Play Activity.csv")))
    assert again.json()["playsImported"] == 0
    assert client.delete("/api/import/apple-history").json() == {"removed": 2}
    assert client.delete("/api/import/spotify-history").json() == {"removed": 2}


def test_nested_zip_size_is_capped(monkeypatch):
    inner = zipped({"Apple Music Play Activity.csv": fixture("Apple Music Play Activity.csv")})
    outer = zipped({"inner.zip": inner})
    monkeypatch.setattr(sh, "MAX_JSON", len(inner) - 1)
    with pytest.raises(sh.ApiError) as err:
        list(sh.history_blobs([("a.zip", io.BytesIO(outer))], xi.APPLE_ACTIVITY_NAME, nested=1))
    assert err.value.status_code == 413
    # Without nesting allowed, the inner zip is just not a history file.
    assert list(sh.history_blobs([("a.zip", io.BytesIO(outer))], xi.APPLE_ACTIVITY_NAME)) == []


def test_apple_history_rejects_other_csv(login):
    client = login()
    r = upload(client, "/api/import/apple-history", ("x.csv", b"a,b\n1,2\n"))
    assert r.status_code == 400
