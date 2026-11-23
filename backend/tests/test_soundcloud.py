"""SoundCloud source: playability, mapping, ids, HLS assembly + Range serving, priority wiring (no network)."""
import asyncio
import struct

import httpx
import pytest

from app import sc_stream, stream
from app import schemas as s
from app import soundcloud_service as sc
from app import unofficial
from app import youtube_service as yt
from app.unofficial_match import Candidate
from app.youtube_service import StreamInfo


def tc(protocol="hls", preset="aac_160k", mime='audio/mp4; codecs="mp4a.40.2"', snipped=False):
    return {"url": f"https://api-v2.soundcloud.com/media/x/{preset}/{protocol}", "preset": preset,
            "snipped": snipped, "format": {"protocol": protocol, "mime_type": mime}}


MP3 = tc("progressive", "mp3_1_0", "audio/mpeg")
AAC96 = tc(preset="aac_96k")


def raw(tid=1, transcodings=None, policy="MONETIZE", **extra):
    t = {
        "kind": "track", "id": tid, "title": "Chief Keef - Almighty So (Leak)", "policy": policy,
        "duration": 180000, "full_duration": 180500, "playback_count": 1234, "streamable": True,
        "artwork_url": "https://i1.sndcdn.com/artworks-abc-large.jpg",
        "user": {"username": "keefleaks", "verified": False},
        "media": {"transcodings": [tc(), AAC96] if transcodings is None else transcodings},
    }
    t.update(extra)
    return t


# ---------------------------------------------------------------- playability + mapping

@pytest.mark.parametrize("t", [
    raw(transcodings=[tc("ctr-encrypted-hls"), tc("cbc-encrypted-hls")]),  # DRM
    raw(policy="SNIP", transcodings=[tc(), MP3]),  # Go+ preview
    raw(transcodings=[tc(snipped=True), tc("progressive", "mp3_0_1", "audio/mpeg", snipped=True)]),
    raw(transcodings=[]),
    raw(transcodings=[tc(preset="abr_sq", mime="audio/mpegurl")]),  # master playlist only
    raw(policy="BLOCK"),
])
def test_unplayable_uploads_are_filtered(t):
    assert not sc.playable(t)
    assert sc.track_from_sc(t) is None


@pytest.mark.parametrize("tcs, want", [
    ([AAC96, MP3, tc()], "aac_160k"),
    ([AAC96, MP3], "mp3_1_0"),
    ([tc(preset="mp3_1_0", mime="audio/mpeg"), MP3], "progressive"),  # progressive MP3 over HLS MP3
    ([AAC96], "aac_96k"),
])
def test_best_transcoding_by_quality(tcs, want):
    best = sc.best_transcoding(raw(transcodings=tcs))
    assert want in (best["preset"], best["format"]["protocol"])


def test_track_mapping():
    t = sc.track_from_sc(raw(42))
    assert (t.id, t.video_id, t.source) == ("sc:42", "sc:42", "soundcloud")
    assert (t.title, t.artist) == ("Almighty So (Leak)", "Chief Keef")  # "Artist - Title" split
    assert t.duration == 180.5 and t.views == 1234
    assert "leak" in t.labels
    assert t.artwork_url == s.proxy_url("https://i1.sndcdn.com/artworks-abc-t500x500.jpg")
    plain = sc.track_from_sc(raw(43, title="Untitled jam", publisher_metadata={"artist": "Chief Keef"}))
    assert plain.artist == "Chief Keef"  # publisher artist beats the uploader name
    assert sc.track_from_sc(raw(44, title="Untitled jam")).artist == "keefleaks"


def test_set_summary_uses_sc_playlist_id():
    p = sc.set_summary({"kind": "playlist", "id": 7, "title": "Almighty So", "track_count": 12,
                        "user": {"username": "keef"}, "artwork_url": None,
                        "tracks": [{"artwork_url": "https://i1.sndcdn.com/a-large.jpg"}]})
    assert p.playlist_id == "sc:7" and p.count == "12 songs"
    assert p.artwork_url == s.proxy_url("https://i1.sndcdn.com/a-t500x500.jpg")


def test_soundcloud_artwork_host_allowed():
    assert stream.host_allowed("https://i1.sndcdn.com/artworks-abc-t500x500.jpg")


# ---------------------------------------------------------------- API calls through the mock transport

class FakeSC:
    """Mock api-v2: routes by path; records calls; can reject the first client_id."""

    def __init__(self, routes, bad_ids=()):
        self.routes, self.bad_ids, self.calls = routes, set(bad_ids), []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append((request.url.path, dict(request.url.params)))
        if request.url.params.get("client_id") in self.bad_ids:
            return httpx.Response(401)
        for path, body in self.routes.items():
            if request.url.path == path or (request.url.host == "soundcloud.com" and path == request.url.path):
                return httpx.Response(200, json=body) if not isinstance(body, str) else httpx.Response(200, text=body)
        return httpx.Response(404)


def install(monkeypatch, fake):
    monkeypatch.setattr(sc, "_http", httpx.AsyncClient(transport=httpx.MockTransport(fake)))


def test_search_endpoint_filters_and_maps(login, client, monkeypatch):
    login()
    fake = FakeSC({
        "/search/tracks": {"collection": [raw(1), raw(2, policy="SNIP"), raw(3, transcodings=[MP3])]},
        "/search/playlists": {"collection": [
            {"kind": "playlist", "id": 9, "title": "Almighty So", "track_count": 3, "user": {"username": "k"}},
            {"kind": "playlist", "id": 10, "title": "empty", "track_count": 0},
        ]},
    })
    install(monkeypatch, fake)
    r = client.get("/api/search/soundcloud", params={"q": "chief keef almighty so"})
    assert r.status_code == 200
    body = r.json()
    assert [t["id"] for t in body["tracks"]] == ["sc:1", "sc:3"]
    assert body["tracks"][0]["source"] == "soundcloud"
    assert [p["playlistId"] for p in body["sets"]] == ["sc:9"]


def test_search_endpoint_survives_soundcloud_down(login, client):
    login()  # conftest's transport answers 503 to everything
    r = client.get("/api/search/soundcloud", params={"q": "anything"})
    assert r.status_code == 200 and r.json() == {"tracks": [], "sets": []}


def test_client_id_refreshed_once_on_401(monkeypatch):
    good = "g" * 32
    fake = FakeSC({
        "/": '<script crossorigin src="https://a-v2.sndcdn.com/assets/app.js"></script>',
        "/assets/app.js": f'x={{client_id:"{good}"}}',
        "/tracks/5": raw(5),
    }, bad_ids={"t" * 32})
    install(monkeypatch, fake)
    monkeypatch.setattr(sc, "write_cache", lambda k, v: None)
    t = asyncio.run(sc.track("sc:5"))
    assert t.id == "sc:5" and sc._client_id == good
    assert [p.get("client_id") for path, p in fake.calls if path == "/tracks/5"] == ["t" * 32, good]


def test_set_page_hydrates_tracks_beyond_inline(monkeypatch):
    inline = [raw(1), raw(2)]
    fake = FakeSC({
        "/playlists/9": {"id": 9, "title": "Almighty So", "set_type": "album", "user": {"username": "k"},
                         "tracks": [*inline, {"id": 3}, {"id": 4}]},
        "/tracks": [raw(4), raw(3, policy="SNIP")],
    })
    install(monkeypatch, fake)
    page = asyncio.run(sc.set_page("sc:9"))
    assert [t.id for t in page.tracks] == ["sc:1", "sc:2", "sc:4"]  # order kept, preview dropped
    assert page.kind == "album" and page.track_count == 3 and page.tracks[0].album == "Almighty So"
    ids = [p["ids"] for path, p in fake.calls if path == "/tracks"]
    assert ids == ["3,4"]


def test_m3u8_parsing_and_encrypted_rejected():
    text = ('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10.0078,\nseg0.m4s\n#EXTINF:4.5,\n'
            'https://cdn.example/seg1.m4s\n#EXT-X-ENDLIST\n')
    init, urls, durs = sc.parse_m3u8(text, "https://cdn.example/a/playlist.m3u8")
    assert init == "https://cdn.example/a/init.mp4"
    assert urls == ["https://cdn.example/a/seg0.m4s", "https://cdn.example/seg1.m4s"] and durs == [10.0078, 4.5]
    with pytest.raises(sc.SoundCloudError):
        sc.parse_m3u8('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"\n#EXTINF:1,\na\n', "https://x/")


# ---------------------------------------------------------------- init rewrite

def full_box(kind, version_flags_and_body):
    return struct.pack(">I4s", 8 + len(version_flags_and_body), kind) + version_flags_and_body


def synthetic_init(movie_ts=1000, media_ts=44100):
    mvhd = full_box(b"mvhd", struct.pack(">IIIII", 0, 0, 0, movie_ts, 0) + bytes(80))
    tkhd = full_box(b"tkhd", struct.pack(">IIIIII", 0, 0, 0, 1, 0, 0) + bytes(60))
    mdhd = full_box(b"mdhd", struct.pack(">IIIII", 0, 0, 0, media_ts, 0) + bytes(4))
    mdia = full_box(b"mdia", mdhd)
    trak = full_box(b"trak", tkhd + mdia)
    mvex = full_box(b"mvex", full_box(b"trex", bytes(24)))
    moov = full_box(b"moov", mvhd + trak + mvex)
    ftyp = full_box(b"ftyp", b"iso5" + bytes(4))
    return ftyp + moov


def test_rewrite_init_sets_duration_adds_mehd_and_one_sidx():
    init = synthetic_init()
    seg0 = full_box(b"styp", b"msdh") + full_box(b"sidx", struct.pack(">IIIIIHH", 0, 1, 48000, 960, 0, 0, 1) + bytes(12))
    out = sc_stream.rewrite_init(init, [10.0, 10.0, 5.5], [100, 200, 50], seg0)
    boxes = {k: (o, n) for k, o, n in sc_stream._boxes(out)}
    assert [k for k, _, _ in sc_stream._boxes(out)] == [b"ftyp", b"moov", b"sidx"]
    sidx = out[boxes[b"sidx"][0]:]
    version, ref_id, ts, ept, first_offset, _, count = struct.unpack(">IIIQQHH", sidx[8:40])
    assert (version >> 24, ref_id, ts, ept, first_offset, count) == (1, 1, 48000, 960, 0, 3)
    refs = [struct.unpack(">III", sidx[40 + 12 * i:52 + 12 * i]) for i in range(3)]
    assert [r[0] for r in refs] == [100, 200, 50] and [r[1] for r in refs] == [480000, 480000, 264000]
    moov = boxes[b"moov"]
    inner = {k: (o, n) for k, o, n in sc_stream._boxes(out, moov[0] + 8, sum(moov))}
    mvhd = out[inner[b"mvhd"][0]:]
    assert struct.unpack(">I", mvhd[24:28])[0] == 25500  # 25.5 s at timescale 1000
    mvex = inner[b"mvex"]
    kinds = [k for k, _, _ in sc_stream._boxes(out, mvex[0] + 8, sum(mvex))]
    assert kinds == [b"mehd", b"trex"]
    trak = inner[b"trak"]
    mdia = next((o, n) for k, o, n in sc_stream._boxes(out, trak[0] + 8, sum(trak)) if k == b"mdia")
    mdhd_off = next(o for k, o, n in sc_stream._boxes(out, mdia[0] + 8, sum(mdia)) if k == b"mdhd")
    assert struct.unpack(">I", out[mdhd_off + 24:mdhd_off + 28])[0] == round(25.5 * 44100)


def test_rewrite_init_leaves_unknown_data_alone():
    assert sc_stream.rewrite_init(b"not an mp4 box", [1.0], [10]) == b"not an mp4 box"


def test_segment_sidx_becomes_free_with_same_size():
    seg = full_box(b"styp", b"msdh") + full_box(b"sidx", bytes(32)) + full_box(b"moof", bytes(16))
    out = sc_stream.neutralize_sidx(seg)
    assert len(out) == len(seg) and [k for k, _, _ in sc_stream._boxes(out)] == [b"styp", b"free", b"moof"]
    assert sc_stream.neutralize_sidx(b"\x00raw mp3 bytes") == b"\x00raw mp3 bytes"


# ---------------------------------------------------------------- HLS assembly + Range serving

SEGS = [bytes([i]) * (3000 + 500 * i) for i in range(8)]
INIT = synthetic_init()


class FakeCDN:
    """Segments with a per-request delay; records fetch order; can expire URLs once."""

    def __init__(self, delay=0.01):
        self.delay, self.order, self.plans, self.expire_once = delay, [], 0, set()

    async def plan(self, track_id):
        self.plans += 1
        gen = self.plans
        return sc.HlsPlan(init=INIT, urls=[f"https://cdn/{gen}/{i}" for i in range(len(SEGS))],
                          durations=[10.0] * len(SEGS), sizes=[len(b) for b in SEGS],
                          content_type="audio/mp4", expires_at=9e9)

    async def get(self, url):
        await asyncio.sleep(self.delay)
        gen, idx = url.split("/")[-2:]
        i = int(idx)
        if i in self.expire_once and gen == "1":
            self.expire_once.discard(i)
            err = sc.SoundCloudError("HTTP 403")
            err.expired = True
            raise err
        self.order.append(i)
        return SEGS[i]


@pytest.fixture()
def cdn(monkeypatch, tmp_path):
    fake = FakeCDN()
    monkeypatch.setattr(sc, "hls_plan", fake.plan)
    monkeypatch.setattr(sc, "get_bytes", fake.get)

    async def kind(track_id):
        return "hls", None

    monkeypatch.setattr(sc, "stream_kind", kind)
    monkeypatch.setattr(sc_stream, "cache_dir", lambda: tmp_path)
    for table in (sc_stream._entries, sc_stream._creating, sc_stream._kinds, sc_stream._progressive):
        table.clear()
    fake.dir = tmp_path
    return fake


def expected_file():
    header = sc_stream.rewrite_init(INIT, [10.0] * len(SEGS), [len(b) for b in SEGS])
    return header + b"".join(SEGS)


def test_hls_probe_full_and_ranges(login, client, cdn):
    login()
    whole = expected_file()
    total = len(whole)
    r = client.get("/api/stream/sc:77", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == whole[:2]
    assert r.headers["content-range"] == f"bytes 0-1/{total}" and r.headers["content-type"] == "audio/mp4"
    r = client.get("/api/stream/sc:77", headers={"Range": "bytes=5000-9999"})
    assert r.status_code == 206 and r.content == whole[5000:10000]
    r = client.get("/api/stream/sc:77", headers={"Range": "bytes=-100"})
    assert r.content == whole[-100:] and r.headers["content-range"] == f"bytes {total - 100}-{total - 1}/{total}"
    r = client.head("/api/stream/sc:77")
    assert r.status_code == 200 and r.headers["content-length"] == str(total) and r.content == b""
    assert client.get("/api/stream/sc:77", headers={"Range": f"bytes={total}-"}).status_code == 416
    r = client.get("/api/stream/sc:77")
    assert r.status_code == 200 and r.content == whole
    assert cdn.plans == 1  # one plan for every request


def test_hls_tail_request_fetches_tail_first_then_file_is_cached(login, client, cdn):
    login()
    cdn.delay = 0.05
    whole = expected_file()
    r = client.get("/api/stream/sc:78", headers={"Range": f"bytes={len(whole) - 10}-"})
    assert r.content == whole[-10:]
    assert cdn.order[0] == len(SEGS) - 1  # the tail did not wait for the fill from the start
    # the background fill completes the file; then it is served from disk with no more fetches
    for _ in range(100):
        if (cdn.dir / "78.m4a").exists():
            break
        client.get("/api/health")
        asyncio.run(asyncio.sleep(0.05))
    assert (cdn.dir / "78.m4a").read_bytes() == whole
    fetched = len(cdn.order)
    sc_stream._entries.clear()
    r = client.get("/api/stream/sc:78", headers={"Range": "bytes=100-199"})
    assert r.status_code == 206 and r.content == whole[100:200] and len(cdn.order) == fetched


def test_hls_expired_segment_replans_once(login, client, cdn):
    login()
    cdn.expire_once = {0}
    whole = expected_file()
    r = client.get("/api/stream/sc:79", headers={"Range": "bytes=0-"})
    assert r.content == whole and cdn.plans == 2


def test_concurrent_requests_share_one_plan_and_fetch(cdn):
    async def run():
        entries = await asyncio.gather(*(sc_stream._entry("sc:80") for _ in range(5)))
        assert len({id(e) for e in entries}) == 1
        await asyncio.gather(*(entries[0].ensure(3) for _ in range(5)))
        return entries[0]

    asyncio.run(run())
    assert cdn.plans == 1 and cdn.order == [3]


def test_lru_evicts_oldest_finished_files(cdn, monkeypatch):
    import os

    for i, age in ((1, 300), (2, 200), (3, 100)):
        p = cdn.dir / f"{i}.m4a"
        p.write_bytes(b"x" * 1000)
        os.utime(p, (1e9 - age, 1e9 - age))
    monkeypatch.setattr(sc_stream, "CACHE_CAP", 3000)
    sc_stream._evict(1000)
    assert sorted(p.name for p in cdn.dir.iterdir()) == ["2.m4a", "3.m4a"]


@pytest.mark.parametrize("vid", ["sc:", "sc:abc", "sc:12:3", "sc:1x", "xx:123"])
def test_bad_ids_rejected(login, client, vid):
    login()
    assert client.get(f"/api/stream/{vid}").status_code == 404
    assert client.post(f"/api/stream/{vid}/prepare").status_code == 404


class _Body(httpx.AsyncByteStream):
    """A streamed (not pre-read) upstream body, like a real network response."""

    def __init__(self, data: bytes):
        self.data = data

    async def __aiter__(self):
        yield self.data


def test_progressive_mp3_is_relayed_and_not_persisted(login, client, monkeypatch):
    login()
    body = bytes(range(256)) * 40
    seen = []

    def cdn(request):
        seen.append(request.headers.get("range"))
        a, _, b = request.headers["range"].removeprefix("bytes=").partition("-")
        start, end = int(a), min(int(b), len(body) - 1)
        return httpx.Response(206, stream=_Body(body[start:end + 1]), headers={
            "Content-Range": f"bytes {start}-{end}/{len(body)}", "Content-Type": "audio/mpeg"})

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(cdn))
    resolves = []

    async def kind(track_id):
        resolves.append(track_id)
        return "progressive", StreamInfo(url="https://cf-media.sndcdn.com/a.128.mp3", expires_at=9e9,
                                         content_type="audio/mpeg")

    monkeypatch.setattr(sc, "stream_kind", kind)
    sc_stream._kinds.clear()
    stream.url_cache._items.clear()
    r = client.get("/api/stream/sc:81", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == body[:2] and r.headers["content-type"] == "audio/mpeg"
    r = client.get("/api/stream/sc:81", headers={"Range": "bytes=100-"})
    assert r.content == body[100:]
    assert resolves == ["sc:81"]  # kind decided once; its URL reused by the relay
    assert stream.read_cache("stream-url:sc:81", stream._STREAM_ROW_TTL) is None


# ---------------------------------------------------------------- priority wiring

TAPE = {"title": "Almighty So", "artist": "Chief Keef", "year": "2013"}
MB_TRACKS = [{"title": f"Song {i}", "length": 200.0} for i in range(10)]


@pytest.fixture()
def tape_env(monkeypatch):
    async def rg(client, rgid):
        return TAPE

    async def tl(client, rgid):
        return MB_TRACKS

    async def no_albums(q):
        return []

    calls = []

    async def yt_full(artist, title):
        calls.append("yt_full")
        return []

    monkeypatch.setattr(unofficial.mb, "release_group", rg)
    monkeypatch.setattr(unofficial.mb, "tracklist", tl)
    monkeypatch.setattr(yt, "search_albums", no_albums)
    monkeypatch.setattr(yt, "find_full_video_candidates", yt_full)
    return calls


def sc_track(i):
    return sc.track_from_sc(raw(100 + i, title=f"Chief Keef - Song {i}"))


def test_unofficial_prefers_a_soundcloud_set(tape_env, monkeypatch):
    the_set = {"kind": "playlist", "id": 9, "title": "Chief Keef - Almighty So", "track_count": 10,
               "duration": 2_000_000, "user": {"username": "keef"}}
    wrong = {"kind": "playlist", "id": 8, "title": "Almighty So 2", "track_count": 10, "user": {"username": "keef"}}

    async def sets(q, limit=10):
        return [wrong, the_set]

    async def uploads(q, limit=10):
        return []

    async def set_tracks(set_id):
        assert set_id == "sc:9"
        return the_set, [sc_track(i) for i in range(9)]

    monkeypatch.setattr(sc, "set_candidates", sets)
    monkeypatch.setattr(sc, "track_candidates", uploads)
    monkeypatch.setattr(sc, "set_tracks", set_tracks)
    tape = asyncio.run(unofficial._resolve(None, "rg1", unofficial._Transient()))
    assert tape.status == "assembled" and len(tape.tracks) == 9
    assert {t.source for t in tape.tracks} == {"soundcloud"} and tape.tracks[0].album == "Almighty So"
    assert tape_env == []  # YouTube was never searched


def test_unofficial_soundcloud_full_upload_before_youtube_video(tape_env, monkeypatch):
    async def sets(q, limit=10):
        return []

    full = Candidate(id="sc:55", title="Chief Keef - Almighty So (Full Mixtape)", channel="keef", duration=2000.0)

    async def uploads(q, limit=10):
        return [full]

    async def has_tracklist(video_id, flaky):
        return video_id == "sc:55"

    monkeypatch.setattr(sc, "set_candidates", sets)
    monkeypatch.setattr(sc, "track_candidates", uploads)
    monkeypatch.setattr(unofficial, "_has_tracklist", has_tracklist)
    tape = asyncio.run(unofficial._resolve(None, "rg1", unofficial._Transient()))
    assert (tape.status, tape.video_id) == ("video", "sc:55")
    assert tape_env == []


def test_per_track_search_tries_soundcloud_first(monkeypatch):
    order = []

    async def sc_cands(q, limit=10):
        order.append("soundcloud")
        return [] if "Song 1" in q else [Candidate(id="sc:1", title="Chief Keef - Song 2", channel="x", duration=200.0,
                                                   track=sc_track(2))]

    async def yt_cands(q, source):
        order.append(source)
        return []

    monkeypatch.setattr(sc, "track_candidates", sc_cands)
    monkeypatch.setattr(yt, "search_track_candidates", yt_cands)
    hit = asyncio.run(unofficial._match_track("Chief Keef", "Song 2", 200.0, set()))
    assert hit and hit.id == "sc:1" and order == ["soundcloud"]
    order.clear()
    asyncio.run(unofficial._match_track("Chief Keef", "Song 1", 200.0, set()))
    assert order == ["soundcloud", "ytdlp", "ytdlp", "ytm_videos", "ytm_videos"]


def test_soundcloud_failure_marks_tape_uncacheable(tape_env, monkeypatch):
    flaky = unofficial._Transient()

    async def no_tracks(base, tracks, flaky_):
        return base

    monkeypatch.setattr(unofficial, "_assemble", no_tracks)
    tape = asyncio.run(unofficial._resolve(None, "rg1", flaky))  # conftest: SoundCloud answers 503
    assert tape.status == "not_found" and flaky.hit and tape_env == ["yt_full"]


def test_mixtape_segments_of_soundcloud_upload(login, client, monkeypatch):
    login()

    async def info(track_id):
        return s.VideoInfo(video_id=track_id, title="Chief Keef - Almighty So", channel="keef", duration=600.0,
                           description="0:00 Intro\n3:10 Song Two\n6:00 Song Three")

    monkeypatch.setattr(sc, "video_info", info)
    m = client.get("/api/mixtape/sc:55").json()
    assert m["source"] == "description"
    assert [t["id"] for t in m["tracks"]] == ["sc:55@0", "sc:55@190", "sc:55@360"]
    assert {t["source"] for t in m["tracks"]} == {"soundcloud"} and m["tracks"][1]["videoId"] == "sc:55"


def test_soundcloud_track_ids_round_trip_through_library(login, client):
    login()
    t = sc_track(1).model_dump(by_alias=True)
    assert client.put("/api/library/likes", json=t).status_code == 200
    assert "sc:101" in client.get("/api/library/like-ids").json()
    assert client.put("/api/resume/sc:101", json={"position": 700}).status_code == 200
    assert client.get("/api/resume/sc:101").json()["position"] == 700
    assert client.delete("/api/library/likes/sc:101").status_code == 200


def test_idle_prepared_entries_are_closed_beyond_cap(cdn, monkeypatch):
    monkeypatch.setattr(sc_stream, "MAX_IDLE", 2)

    async def run():
        for i in range(4):
            await sc_stream.prepare(f"sc:{90 + i}")

    asyncio.run(run())
    assert list(sc_stream._entries) == ["sc:92", "sc:93"]
    assert sorted(p.name for p in cdn.dir.iterdir()) == ["92.part", "93.part"]


def test_saved_set_opens_through_album_route(login, client, monkeypatch):
    login()

    async def page(set_id):
        return s.AlbumPage(browse_id=set_id, kind="album", title="Almighty So")

    monkeypatch.setattr(sc, "set_page", page)
    assert client.get("/api/album/sc:9").json()["title"] == "Almighty So"
    assert client.get("/api/ytplaylist/sc:9").json()["browseId"] == "sc:9"
    assert client.get("/api/related/sc:9").json() == []  # SoundCloud down (conftest): autoplay gets []


# ---------------------------------------------------------------- review fixes

def test_lease_taken_before_fill_finishes_keeps_reading(cdn):
    async def run():
        entry = await sc_stream._entry("sc:95")
        lease = entry.lease()  # what serve() does before returning the response
        await asyncio.gather(*(entry.ensure(i) for i in range(len(SEGS))))  # fill finishes first
        assert entry.complete and "sc:95" in sc_stream._entries  # not released: a reader holds it
        body = b"".join([c async for c in entry.iter_range(lease, 0, entry.total - 1)])
        assert "sc:95" not in sc_stream._entries  # released by the body's finally
        return body

    assert asyncio.run(run()) == expected_file()


def test_unstarted_body_lease_is_released_once(cdn):
    async def run():
        entry = await sc_stream._entry("sc:96")
        lease = entry.lease()
        lease.release()
        lease.release()
        return entry.readers

    assert asyncio.run(run()) == 0


def test_client_id_refresh_only_on_401_and_rate_limited(monkeypatch):
    fake = FakeSC({"/": '<script src="https://a-v2.sndcdn.com/assets/app.js"></script>',
                   "/assets/app.js": 'x={client_id:"' + "n" * 32 + '"}'}, bad_ids={"t" * 32, "n" * 32})
    install(monkeypatch, fake)
    monkeypatch.setattr(sc, "write_cache", lambda k, v: None)
    scrapes = lambda: sum(1 for path, _ in fake.calls if path == "/")  # noqa: E731
    for _ in range(3):
        with pytest.raises(sc.SoundCloudError):
            asyncio.run(sc.raw_track("sc:1" + str(_)))
    assert scrapes() == 1  # later 401s inside the window do not scrape again

    install(monkeypatch, lambda req: (fake.calls.append((req.url.path, {})), httpx.Response(403))[1])
    monkeypatch.setattr(sc, "_last_refresh", float("-inf"))
    with pytest.raises(sc.SoundCloudError):
        asyncio.run(sc.raw_track("sc:99"))
    assert scrapes() == 1  # 403 never refreshes


@pytest.mark.parametrize("init", [
    synthetic_init()[:60],  # truncated inside the moov
    full_box(b"ftyp", b"iso5") + full_box(b"moov", full_box(b"mvhd", bytes(12))),  # mvhd too short
    full_box(b"ftyp", b"iso5") + full_box(b"moov", synthetic_init()[36:144]),  # no trak
])
def test_malformed_init_falls_back_to_original(init):
    assert sc_stream.rewrite_init(init, [10.0], [100]) == init


def test_huge_rendition_gets_durations_but_no_sidx():
    out = sc_stream.rewrite_init(synthetic_init(), [1.0] * 70000, [10] * 70000)
    assert [k for k, _, _ in sc_stream._boxes(out)] == [b"ftyp", b"moov"] and not sc_stream.has_index(out)
    assert sc_stream._movie_duration(out) == 70000 * 1000


def test_eviction_counts_parts_and_skips_files_being_served(cdn, monkeypatch):
    import os

    for name, age in (("1.m4a", 300), ("2.m4a", 200)):
        p = cdn.dir / name
        p.write_bytes(b"x" * 1000)
        os.utime(p, (1e9 - age, 1e9 - age))
    (cdn.dir / "3.part").write_bytes(b"x" * 1000)
    served = sc_stream.Lease(None, os.open(cdn.dir / "1.m4a", os.O_RDONLY), cdn.dir / "1.m4a")
    monkeypatch.setattr(sc_stream, "CACHE_CAP", 2500)
    sc_stream._evict(500)  # 3000 used (the .part counts) + 500 > 2500
    assert sorted(p.name for p in cdn.dir.iterdir()) == ["1.m4a", "3.part"]  # 1 is in use: 2 went
    served.release()
    assert sc_stream._open_files == {}


# ---------------------------------------------------------------- one artist profile across sources

def _known_artist():
    from app.external_cache import write_cache

    write_cache("attr:artist:chiefkeef", {"v": {"name": "Chief Keef", "id": "UCkeef"}})


def test_soundcloud_publisher_artist_is_attributed_and_recorded(login, client):
    login()
    _known_artist()
    raws = [raw(201, title="Untitled jam", publisher_metadata={"artist": "Chief Keef"}),
            raw(202, title="Untitled jam", user={"username": "Chief Keef", "verified": False})]
    tracks = asyncio.run(sc.tracks_from(raws))
    assert tracks[0].artist_id == "UCkeef"  # publisher metadata counts as an artist account
    assert tracks[1].artist_id is None  # an unverified uploader name alone does not
    # recording from a client payload (no artistId) credits it the same way
    payload = tracks[0].model_copy(update={"artist_id": None}).model_dump(by_alias=True)
    assert client.post("/api/history", json={"track": payload}).status_code == 200
    stored = client.get("/api/history").json()[0]["track"]
    assert stored["artistId"] == "UCkeef"


def _t(tid, source, artist, artist_id=None, art=None):
    return s.Track(id=tid, video_id=tid, source=source, title="x", original_title="x", artist=artist,
                   artist_id=artist_id, artwork_url=art)


def test_stats_merge_one_artist_across_three_sources(client):
    from conftest import stats_top_artists as top_artists

    played = [_t("a", "ytmusic", "Chief Keef", "UCkeef", "/ytm.jpg"), _t("sc:1", "soundcloud", "Chief Keef", art="/sc.jpg"),
              _t("b", "youtube", "Chief Keef ft. Tadoe", art="/yt.jpg")]
    rows = top_artists(played)
    assert [(r.artist, r.artist_id, r.plays, r.artwork_url) for r in rows] == [("Chief Keef", "UCkeef", 3, "/ytm.jpg")]


def test_stats_name_only_rows_merge_once_cache_knows_the_id(client):
    from conftest import stats_top_artists as top_artists

    played = [_t("sc:1", "soundcloud", "chief keef"), _t("b", "youtube", "Chief Keef")]
    assert [(r.artist_id, r.plays) for r in top_artists(played)] == [(None, 2)]  # grouped by name, no id yet
    _known_artist()
    rows = top_artists(played)
    assert [(r.artist, r.artist_id, r.plays) for r in rows] == [("Chief Keef", "UCkeef", 2)]


def test_backfill_credits_stored_tracks(client):
    from sqlmodel import Session

    from app import attribution, db
    from app.tracks_repo import load_tracks, upsert_track

    _known_artist()
    with Session(db.get_engine()) as session:
        upsert_track(session, s.Track(id="sc:7", video_id="sc:7", source="soundcloud", title="Song",
                                      original_title="Chief Keef - Song", artist="Chief Keef"))
        session.commit()
    assert asyncio.run(attribution.backfill(delay=0, pause=0)) == 1
    with Session(db.get_engine()) as session:
        assert load_tracks(session, ["sc:7"])["sc:7"].artist_id == "UCkeef"
