"""GET /api/credits: Genius song credits, only for a confident title + primary artist match."""
import httpx
import pytest

from app import genius


def song_hit(song_id, title, primary, primaries=None):
    names = primaries or [primary]
    return {"type": "song", "result": {
        "_type": "song", "id": song_id, "title": title, "primary_artist": {"name": primary},
        "primary_artists": [{"name": n} for n in names],
    }}


# Trimmed from the real answers for Kendrick Lamar "luther" (search/multi, songs/11146175).
LUTHER_SEARCH = {"sections": [
    {"type": "top_hit", "hits": [
        song_hit(11146217, "Kendrick Lamar - luther ft. SZA (Traducción al Español)", "Genius Traducciones al Español"),
    ]},
    {"type": "song", "hits": [
        song_hit(11146175, "luther", "Kendrick Lamar", ["Kendrick Lamar", "SZA"]),
    ]},
]}
LUTHER_SONG = {"song": {
    "id": 11146175, "title": "luther", "url": "https://genius.com/Kendrick-lamar-and-sza-luther-lyrics",
    "primary_artist": {"name": "Kendrick Lamar"},
    "primary_artists": [{"name": "Kendrick Lamar"}, {"name": "SZA"}],
    "featured_artists": [],
    "writer_artists": [{"name": "Kendrick Lamar"}, {"name": "SZA"}, {"name": "Jack Antonoff"}],
    "producer_artists": [{"name": "Jack Antonoff"}, {"name": "Sounwave"}],
    "custom_performances": [
        {"label": "Additional Vocals", "artists": [{"name": "Sam Dew"}]},
        {"label": "Strings", "artists": [{"name": "Drew Forde"}]},
        {"label": "Label", "artists": [{"name": "pgLang"}]},
        {"label": "Mixing Engineer", "artists": [{"name": "Oli Jacobs"}]},
        {"label": "Video Producer", "artists": [{"name": "Dave Free"}]},
        {"label": "Vocal Producer", "artists": [{"name": "Matt Schaeffer"}]},
        {"label": "Drum Programming", "artists": [{"name": "Sounwave"}]},
        {"label": "String Arrangement", "artists": [{"name": "Geoff Gallegos"}]},
    ],
}}


@pytest.fixture
def genius_api(login, client, monkeypatch):
    """Logs in and routes Genius calls to `answers` (path -> response dict, or an int status)."""
    login()
    monkeypatch.setattr(genius, "GATE_SECONDS", 0)
    answers: dict = {}
    calls: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/")
        calls.append(path)
        a = answers.get(path, 404)
        if isinstance(a, int):
            return httpx.Response(a)
        return httpx.Response(200, json={"meta": {"status": 200}, "response": a})

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    return answers, calls


def get(client, title, artist, duration=177):
    r = client.get("/api/credits", params={"title": title, "artist": artist, "duration": duration})
    assert r.status_code == 200, r.text
    return r.json()


def test_confident_match_returns_grouped_credits(genius_api, client):
    answers, _ = genius_api
    answers["search/multi"] = LUTHER_SEARCH
    answers["songs/11146175"] = LUTHER_SONG
    body = get(client, "luther", "Kendrick Lamar & SZA")
    assert body["performers"] == [
        {"name": "Kendrick Lamar", "roles": ["Main artist"]},
        {"name": "SZA", "roles": ["Main artist"]},
        {"name": "Sam Dew", "roles": ["Additional Vocals"]},
        {"name": "Drew Forde", "roles": ["Strings"]},
    ]  # label, studio work and video crew are not performers
    assert [c["name"] for c in body["writers"]] == ["Kendrick Lamar", "SZA", "Jack Antonoff"]
    assert [c["name"] for c in body["producers"]] == ["Jack Antonoff", "Sounwave"]
    assert body["url"] == "https://genius.com/Kendrick-lamar-and-sza-luther-lyrics"


def test_second_primary_artist_also_matches(genius_api, client):
    answers, _ = genius_api
    answers["search/multi"] = LUTHER_SEARCH
    answers["songs/11146175"] = LUTHER_SONG
    assert get(client, "luther (feat. Kendrick Lamar)", "SZA")["producers"]


def test_featured_artist_is_not_a_match(genius_api, client):
    answers, calls = genius_api
    answers["search/multi"] = {"sections": [{"type": "song", "hits": [
        {"type": "song", "result": {**song_hit(1, "Song", "Main Act")["result"], "featured_artists": [{"name": "Guest"}]}},
    ]}]}
    assert get(client, "Song", "Guest") == {"performers": [], "writers": [], "producers": [], "url": None}
    assert not any(c.startswith("songs/") for c in calls)


def test_remix_does_not_take_the_originals_credits(genius_api, client):
    answers, calls = genius_api
    answers["search/multi"] = LUTHER_SEARCH
    answers["songs/11146175"] = LUTHER_SONG
    assert get(client, "luther (Remix)", "Kendrick Lamar")["writers"] == []
    assert not any(c.startswith("songs/") for c in calls)


def test_translation_page_with_same_title_never_matches(genius_api, client):
    answers, _ = genius_api
    answers["search/multi"] = {"sections": [LUTHER_SEARCH["sections"][0]]}
    assert get(client, "luther", "Kendrick Lamar")["performers"] == []


def test_answers_are_cached_misses_included(genius_api, client):
    answers, calls = genius_api
    answers["search/multi"] = LUTHER_SEARCH
    answers["songs/11146175"] = LUTHER_SONG
    first = get(client, "luther", "Kendrick Lamar")
    assert get(client, "luther", "Kendrick Lamar", duration=180) == first  # duration is not in the key
    get(client, "Unknown", "Nobody")
    get(client, "Unknown", "Nobody")
    assert calls == ["search/multi", "songs/11146175", "search/multi"]


def test_genius_outage_answers_empty_and_is_not_cached(genius_api, client):
    answers, calls = genius_api
    answers["search/multi"] = 503
    assert get(client, "luther", "Kendrick Lamar")["writers"] == []
    answers["search/multi"] = LUTHER_SEARCH
    answers["songs/11146175"] = LUTHER_SONG
    assert get(client, "luther", "Kendrick Lamar")["writers"]
    assert calls == ["search/multi", "search/multi", "songs/11146175"]


def test_requires_login(client):
    assert client.get("/api/credits", params={"title": "a", "artist": "b"}).status_code == 401


def test_catalog_title_credits_and_tags_are_ignored(genius_api, client):
    answers, _ = genius_api
    answers["search/multi"] = LUTHER_SEARCH
    answers["songs/11146175"] = LUTHER_SONG
    assert get(client, "luther (with sza) [Explicit]", "Kendrick Lamar, SZA")["writers"]


def test_voices_come_before_players(genius_api, client):
    answers, _ = genius_api
    answers["search/multi"] = LUTHER_SEARCH
    song = {**LUTHER_SONG["song"], "custom_performances": [
        {"label": "Strings", "artists": [{"name": "Drew Forde"}]},
        {"label": "Background Vocals", "artists": [{"name": "Sam Dew"}]},
    ]}
    answers["songs/11146175"] = {"song": song}
    assert [p["name"] for p in get(client, "luther", "Kendrick Lamar")["performers"]][2:] == ["Sam Dew", "Drew Forde"]
