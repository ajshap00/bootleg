"""Loading-time behavior: shared builds, caches and background prewarms."""
import asyncio
import threading
import time

from app import musicbrainz as mb
from app import schemas as s
from app import spotify_catalog as spc
from app import unofficial, unreleased
from app import youtube_service as yt
from app.routers import catalog, imports


def _artist_raw(browse_id):
    return {"name": "Cole", "albums": {"results": [{"browseId": "MPREb_a", "title": "KOD", "year": "2018"}]},
            "singles": {"results": []}}, False


def _patch_artist(monkeypatch, lookups, delay=0.0):
    def lookup(browse_id):
        lookups.append(browse_id)
        time.sleep(delay)
        return _artist_raw(browse_id)

    monkeypatch.setattr(yt, "_artist_or_channel_blocking", lookup)
    monkeypatch.setattr(yt, "_ytdlp_search_blocking", lambda *_a, **_k: [])
    monkeypatch.setattr(yt, "_artist_songs_blocking", lambda _id: [])
    catalog.artist_cache.clear()
    unreleased._raw_cache.clear()


def test_concurrent_artist_page_misses_share_one_build(monkeypatch):
    lookups = []
    _patch_artist(monkeypatch, lookups, delay=0.2)

    async def run():
        return await asyncio.gather(catalog.artist_page("UCshare"), catalog.artist_page("UCshare"),
                                    catalog.artist_page("UCshare"))

    pages = asyncio.run(run())
    assert lookups == ["UCshare"]  # one get_artist for all three callers
    assert all(p.name == "Cole" for p in pages)
    assert "UCshare" in unreleased._raw_cache  # the Unreleased shelf reuses this lookup


def test_unreleased_lookup_joins_the_artist_page_lookup(monkeypatch):
    lookups = []
    _patch_artist(monkeypatch, lookups, delay=0.2)

    async def run():
        page = asyncio.ensure_future(catalog.artist_page("UCjoin"))
        await asyncio.sleep(0.05)  # the artist page's lookup is running
        raw = await unreleased.artist_raw("UCjoin", 2.0)
        await page
        return raw

    raw, is_channel = asyncio.run(run())
    assert lookups == ["UCjoin"] and raw["name"] == "Cole" and not is_channel


def test_artist_page_prewarms_the_unreleased_shelf(client, monkeypatch):
    _patch_artist(monkeypatch, [])
    monkeypatch.setattr(catalog, "PREWARM_UNRELEASED", True)
    catalog.unreleased_cache.clear()
    runs = []

    async def shelf(browse_id):
        runs.append(browse_id)
        return [], False

    monkeypatch.setattr(unreleased, "artist_unreleased", shelf)

    async def run():
        await catalog.artist("UCwarm", None, prefetch=True)
        assert runs == []  # a prefetch builds the page only
        await catalog.artist("UCwarm", None)
        for _ in range(20):
            await asyncio.sleep(0.01)
            if catalog.unreleased_cache.get("UCwarm") is not None:
                break
        await catalog.artist_unreleased("UCwarm")  # served from the prewarmed cache

    asyncio.run(run())
    assert runs == ["UCwarm"]


def test_artist_catalog_lookup_starts_before_the_yt_fanout_ends(monkeypatch):
    lookups = []
    _patch_artist(monkeypatch, lookups)
    events = []
    gate = threading.Event()

    def songs(_id):
        events.append("songs")
        gate.wait(2)
        return []

    async def artist_catalog(name, titles):
        events.append(("catalog", name, tuple(titles)))
        gate.set()
        return None

    monkeypatch.setattr(yt, "_artist_songs_blocking", songs)
    monkeypatch.setattr(catalog.cm, "artist_catalog", artist_catalog)
    raw = _artist_raw("x")[0]
    raw["songs"] = {"browseId": "VLsongs", "results": []}
    monkeypatch.setattr(yt, "_artist_or_channel_blocking", lambda _b: (raw, False))
    started = time.monotonic()
    asyncio.run(catalog.artist_page("UCearly"))
    assert time.monotonic() - started < 1.5  # the songs call was not left waiting for its gate
    assert ("catalog", "Cole", ("KOD",)) in events


def test_track_and_related_are_cached(client, monkeypatch):
    calls = []

    async def track(video_id):
        calls.append(("track", video_id))
        return s.Track(id=video_id, video_id=video_id, source="youtube", title="T", original_title="T", artist="A", duration=200)

    async def related(video_id, limit=25):
        calls.append(("related", video_id))
        return []

    monkeypatch.setattr(yt, "track", track)
    monkeypatch.setattr(yt, "related", related)

    async def run():
        for _ in range(2):
            await catalog.track("vidCache001")
            await catalog.related("vidCache001")

    asyncio.run(run())
    assert calls == [("track", "vidCache001"), ("related", "vidCache001")]


class _FullAlbumYTM:
    def get_album(self, browse_id):
        return {"title": "KOD", "type": "Album", "year": "2018", "trackCount": 1,
                "artists": [{"name": "J. Cole", "id": "UCcole"}], "thumbnails": [],
                "tracks": [{"videoId": "vidKod00001", "title": "KOD", "artists": [{"name": "J. Cole", "id": "UCcole"}],
                            "duration_seconds": 200, "videoType": "MUSIC_VIDEO_TYPE_ATV"}]}


def test_complete_album_is_cached_in_full_when_catalog_is_slow(monkeypatch):
    monkeypatch.setattr(yt, "_ytmusic", lambda: _FullAlbumYTM())
    monkeypatch.setattr(spc, "enabled", lambda: True)

    async def slow(path, params=None):
        await asyncio.sleep(5)

    monkeypatch.setattr(spc, "_get", slow)
    monkeypatch.setattr(catalog, "ALBUM_CATALOG_WAIT", 0.05)
    catalog.album_cache.clear()
    page = asyncio.run(catalog._album("MPREb_kodfull"))
    assert [t.id for t in page.tracks] == ["vidKod00001"]
    exp, _ = catalog.album_cache._items["MPREb_kodfull"]
    assert exp - time.monotonic() > catalog.DEGRADED_TTL  # YT listed every track: full TTL


def test_plain_lyrics_after_a_provider_timeout_are_cached_briefly(login, client, monkeypatch):
    login()
    catalog.lyrics_cache.clear()
    plain = s.Lyrics(plain="words", source="genius")
    cases = [("Timeout", plain, False, False), ("Complete", plain, True, True),
             ("Synced", s.Lyrics(synced=[s.LyricLine(t=1.0, text="w")], source="lrclib"), False, True)]
    for artist, found, complete, full in cases:
        async def lookup(*_a, found=found, complete=complete, **_k):
            return catalog.lyrics_mod.LyricsLookup(found, complete)

        monkeypatch.setattr(catalog.lyrics_mod, "lookup_lyrics", lookup)
        assert client.get("/api/lyrics", params={"title": "Song", "artist": artist}).status_code == 200
        exp, _ = catalog.lyrics_cache._items[f"None|Song|{artist}|"]
        assert (exp - time.monotonic() > catalog.LYRICS_MISS_TTL) is full, artist


def test_failed_musicbrainz_list_is_remembered(monkeypatch):
    calls = []

    async def find_artist(client, name):
        calls.append(name)
        raise mb.MusicBrainzError("MusicBrainz is unavailable")

    async def projects(client, name):
        return []

    monkeypatch.setattr(mb, "find_artist", find_artist)
    monkeypatch.setattr(unofficial.genius, "artist_projects", projects)
    assert asyncio.run(unofficial.list_releases(None, "Down Artist", [])) == []
    assert asyncio.run(unofficial.list_releases(None, "Down Artist", [])) == []
    assert calls == ["Down Artist"]  # the second visit pays no MusicBrainz backoff
    unofficial._mb_failed.clear()
    asyncio.run(unofficial.list_releases(None, "Down Artist", []))
    assert len(calls) == 2


def test_genius_runs_alongside_musicbrainz(monkeypatch):
    order = []

    async def find_artist(client, name):
        order.append("mb:start")
        await asyncio.sleep(0.1)
        order.append("mb:end")
        return None

    async def projects(client, name):
        order.append("genius")
        return []

    monkeypatch.setattr(mb, "find_artist", find_artist)
    monkeypatch.setattr(unofficial.genius, "artist_projects", projects)
    asyncio.run(unofficial.list_releases(None, "Parallel", []))
    assert order.index("genius") < order.index("mb:end")


def test_resolve_starts_the_stream_resolve(login, client, monkeypatch):
    login()
    monkeypatch.setattr(imports, "PREPARE_ON_RESOLVE", True)
    warmed = []

    async def resolve_track(track_id):
        return s.Track(id="vidWarm0001", video_id="vidWarm0001", source="youtube", title="T", original_title="T", artist="A", duration=200)

    async def info(video_id, force=False):
        warmed.append(video_id)

    monkeypatch.setattr(imports, "resolve_track", resolve_track)
    monkeypatch.setattr(imports.stream, "get_stream_info", info)
    r = client.get("/api/resolve/spotify:4uLU6hMCjMI75M1A2tKUQC")
    assert r.status_code == 200 and r.json()["videoId"] == "vidWarm0001"
    assert warmed == ["vidWarm0001"]
