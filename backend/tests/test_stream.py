import asyncio
import re

import httpx
import pytest

from app import stream, youtube_service
from app.youtube_service import ExtractionError, StreamInfo

SIZE = 3_000_000
BLOB = bytes((i * 7 + i // 251) % 256 for i in range(SIZE))
VID = "abc12345678"


class _Body(httpx.AsyncByteStream):
    def __init__(self, data: bytes):
        self.data = data

    async def __aiter__(self):
        for i in range(0, len(self.data), 100_000):
            yield self.data[i : i + 100_000]


def reply(status: int, body: bytes = b"", headers: dict | None = None) -> httpx.Response:
    """Streaming response like a real network body (Response(content=) is pre-read)."""
    return httpx.Response(status, headers=headers or {}, stream=_Body(body))


class Upstream:
    """Mock googlevideo: honours Range, can answer 403 once."""

    def __init__(self):
        self.calls = []
        self.fail_with: int | None = None
        self.ignore_range = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        rng = request.headers.get("range")
        self.calls.append((str(request.url), rng))
        if self.fail_with and "fresh" not in str(request.url):
            return reply(self.fail_with)
        if rng and not self.ignore_range:
            spec = rng.removeprefix("bytes=")
            a, _, b = spec.partition("-")
            start = int(a) if a else SIZE - int(b)
            end = min(int(b), SIZE - 1) if a and b else SIZE - 1
            if start >= SIZE:
                return reply(416, headers={"Content-Range": f"bytes */{SIZE}"})
            body = BLOB[start : end + 1]
            return reply(206, body, {
                "Content-Range": f"bytes {start}-{end}/{SIZE}", "Content-Length": str(len(body)), "Accept-Ranges": "bytes",
                "Content-Type": "audio/mp4",
            })
        return reply(200, BLOB, {"Content-Length": str(SIZE), "Accept-Ranges": "bytes", "Content-Type": "audio/mp4"})


@pytest.fixture()
def upstream(login, client, monkeypatch):
    login()
    up = Upstream()
    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(up))
    stream.url_cache._items.clear()
    stream._totals.clear()
    stream._heads.clear()
    stream._head_tasks.clear()
    resolves = []

    async def fake_resolve(video_id):
        resolves.append(video_id)
        suffix = "fresh" if len(resolves) > 1 else "old"
        return StreamInfo(url=f"https://rr1.googlevideo.com/videoplayback?{suffix}=1&expire=9999999999", expires_at=9999999999.0)

    monkeypatch.setattr(youtube_service, "resolve_stream", fake_resolve)
    up.resolves = resolves
    return up


def test_probe_bytes_0_1(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206
    assert r.headers["content-range"] == f"bytes 0-1/{SIZE}"
    assert r.headers["content-length"] == "2" and r.headers["accept-ranges"] == "bytes"
    assert r.headers["content-type"] == "audio/mp4"
    assert r.content == BLOB[:2]


def test_mid_file_range_exact_bytes(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=1000000-1000999"})
    assert r.status_code == 206 and len(r.content) == 1000 and r.content == BLOB[1_000_000:1_001_000]
    assert r.headers["content-range"] == f"bytes 1000000-1000999/{SIZE}"
    assert upstream.calls[-1][1] == "bytes=1000000-1000999"  # forwarded upstream


def test_open_ended_and_suffix_ranges(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=2999000-"})
    assert r.status_code == 206 and r.content == BLOB[2_999_000:]
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=-10"})
    assert r.status_code == 206 and r.content == BLOB[-10:]


def test_no_range_is_full_200(client, upstream):
    r = client.get(f"/api/stream/{VID}")
    assert r.status_code == 200 and r.headers["content-length"] == str(SIZE) and r.content == BLOB
    assert r.headers["accept-ranges"] == "bytes" and r.headers["content-type"] == "audio/mp4"
    assert "content-range" not in r.headers
    # range-less clients are fetched with a bounded range upstream
    assert upstream.calls[-1][1] == f"bytes=0-{stream.UPSTREAM_SPAN - 1}"


def test_unsatisfiable_range_416(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": f"bytes={SIZE + 5}-"})
    assert r.status_code == 416 and r.headers["content-range"] == f"bytes */{SIZE}"


def test_head_has_headers_and_no_body(client, upstream):
    r = client.head(f"/api/stream/{VID}")
    assert r.status_code == 200 and r.headers["content-length"] == str(SIZE) and r.content == b""
    assert r.headers["accept-ranges"] == "bytes" and r.headers["content-type"] == "audio/mp4"
    r = client.head(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.headers["content-range"] == f"bytes 0-1/{SIZE}"


def test_url_cached_across_requests(client, upstream):
    client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    client.get(f"/api/stream/{VID}", headers={"Range": "bytes=5-9"})
    assert upstream.resolves == [VID]


@pytest.mark.parametrize("status", [403, 410])
def test_reresolves_once_on_403_410(client, upstream, status):
    upstream.fail_with = status
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and r.content == BLOB[:10]
    assert len(upstream.resolves) == 2 and "fresh" in upstream.calls[-1][0]


def test_persistent_403_becomes_502_not_loop(client, upstream):
    calls = []

    def always_403(request):
        calls.append(str(request.url))
        return reply(403)

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(always_403))
    r = client.get(f"/api/stream/{VID}")
    assert r.status_code == 502 and r.json()["error"] == "extraction_failed"
    assert len(calls) == 2  # original + exactly one retry


def test_extraction_error_maps_to_502_with_hint(client, upstream, monkeypatch):
    async def boom(video_id):
        raise ExtractionError("Stream resolve failed", "Sign in to confirm")

    monkeypatch.setattr(youtube_service, "resolve_stream", boom)
    stream.url_cache._items.clear()
    r = client.get(f"/api/stream/{VID}")
    assert r.status_code == 502
    body = r.json()
    assert body["error"] == "extraction_failed" and "pip install -U yt-dlp" in body["message"]


def test_bad_video_id_rejected(client, upstream):
    assert client.get("/api/stream/..%2Fetc").status_code in (404, 400)


def test_prepare_resolves_and_caches(client, upstream):
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": None}
    client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert upstream.resolves == [VID]


def test_cache_expiry_uses_margin():
    cache = stream.StreamUrlCache()
    import time
    asyncio.run(cache.put("a", StreamInfo(url="u", expires_at=time.time() + 200)))  # inside the 5 minute margin
    assert asyncio.run(cache.get("a")) is None
    asyncio.run(cache.put("b", StreamInfo(url="u", expires_at=time.time() + 1000)))
    assert asyncio.run(cache.get("b")) is not None


def test_expiry_parsed_from_url():
    assert youtube_service._expiry("https://x/y?a=1&expire=1700000000&b=2") == 1700000000.0


def test_image_proxy_allowlist_and_cache_header(client, upstream):
    def img(request):
        return httpx.Response(200, content=b"\xff\xd8\xff", headers={"content-type": "image/jpeg"})

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(img))
    ok = client.get("/api/img", params={"u": "https://i.ytimg.com/vi/x/hq.jpg"})
    assert ok.status_code == 200 and ok.headers["cache-control"].startswith("public, max-age=604800")
    assert ok.headers["content-type"] == "image/jpeg"
    for bad in ["https://evil.com/a.jpg", "https://ytimg.com.evil.com/a.jpg", "http://127.0.0.1/x", "file:///etc/passwd", "https://notytimg.com/a.jpg"]:
        assert client.get("/api/img", params={"u": bad}).status_code == 400, bad
    assert client.get("/api/img", params={"u": "https://lh3.googleusercontent.com/a=w544"}).status_code == 200


def test_waiting_url_is_polled_until_it_warms_up(client, upstream, monkeypatch):
    import time

    monkeypatch.setattr(stream, "WARMUP_POLL", 0.01)

    async def waiting(video_id):
        upstream.resolves.append(video_id)
        return StreamInfo(url="https://rr1.googlevideo.com/x?expire=9999999999", expires_at=9999999999.0,
                          available_at=time.time() + 5)

    monkeypatch.setattr(youtube_service, "resolve_stream", waiting)
    seen = []

    def warming(request):
        seen.append(1)
        return reply(403) if len(seen) < 4 else reply(206, b"ab", {"Content-Range": "bytes 0-1/9", "Content-Length": "2"})

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(warming))
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == b"ab"
    assert len(seen) == 4 and upstream.resolves == [VID]  # polled the same URL, no re-resolve


def test_url_without_wait_is_not_polled(client, upstream):
    upstream.fail_with = 403
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and len(upstream.calls) == 2  # one 403, then straight to re-resolve


def test_suffix_range_probes_total_and_forwards_absolute_range(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=-10"})
    assert r.status_code == 206 and len(r.content) == 10 and r.content == BLOB[-10:]
    assert r.headers["content-range"] == f"bytes {SIZE - 10}-{SIZE - 1}/{SIZE}"
    assert [c[1] for c in upstream.calls] == ["bytes=0-0", f"bytes={SIZE - 10}-{SIZE - 1}"]
    client.get(f"/api/stream/{VID}", headers={"Range": "bytes=-5"})
    assert len(upstream.calls) == 3  # total now cached: no second probe


def test_suffix_larger_than_file_serves_whole_file_as_206(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": f"bytes=-{SIZE * 2}"})
    assert r.status_code == 206 and r.content == BLOB
    assert r.headers["content-range"] == f"bytes 0-{SIZE - 1}/{SIZE}"


def test_multi_range_served_as_plain_200(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1,5-6"})
    assert r.status_code == 200 and r.content == BLOB and "content-range" not in r.headers
    assert upstream.calls[-1][1] == f"bytes=0-{stream.UPSTREAM_SPAN - 1}"


def test_bare_dash_range_ignored(client, upstream):
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=-"})
    assert r.status_code == 200 and r.content == BLOB and "content-range" not in r.headers


@pytest.mark.parametrize("rng", ["bytes=-0", "bytes=9-3"])
def test_invalid_ranges_416(client, upstream, rng):
    r = client.get(f"/api/stream/{VID}", headers={"Range": rng})
    assert r.status_code == 416
    assert r.headers["content-range"] == f"bytes */{SIZE}"


def test_concurrent_resolves_coalesce(upstream, monkeypatch):
    gate = asyncio.Event()
    count = 0

    async def slow(video_id):
        nonlocal count
        count += 1
        await gate.wait()
        return StreamInfo(url="https://rr1.googlevideo.com/x?expire=9999999999", expires_at=9999999999.0)

    monkeypatch.setattr(youtube_service, "resolve_stream", slow)
    stream.url_cache._items.clear()

    async def run():
        tasks = [asyncio.ensure_future(stream.get_stream_info(VID)) for _ in range(2)]
        tasks.append(asyncio.ensure_future(stream.get_stream_info(VID, force=True)))
        await asyncio.sleep(0.01)
        gate.set()
        return await asyncio.gather(*tasks)

    infos = asyncio.run(run())
    assert count == 1 and infos[0] is infos[1] is infos[2] and not stream._inflight


def test_failed_shared_resolve_raises_for_all_and_clears(upstream, monkeypatch):
    async def boom(video_id):
        await asyncio.sleep(0.01)
        raise ExtractionError("nope")

    monkeypatch.setattr(youtube_service, "resolve_stream", boom)
    stream.url_cache._items.clear()

    async def run():
        return await asyncio.gather(
            stream.get_stream_info(VID), stream.get_stream_info(VID), return_exceptions=True
        )

    results = asyncio.run(run())
    assert all(isinstance(r, ExtractionError) for r in results) and not stream._inflight


async def _no_direct(video_id):
    raise youtube_service.DirectResolveError("off in this test")


def test_resolve_prefers_fast_client_and_falls_back(monkeypatch):
    import time

    calls = []
    url = "https://rr1.googlevideo.com/videoplayback?expire=1900000000"

    def extract(video_id, extractor_args):
        calls.append(extractor_args["youtube"].get("player_client"))
        if len(calls) == 1 and fail_fast:
            raise RuntimeError("Requested format is not available")
        # yt-dlp reports "now" (already past) when there is no ad wait
        return {"url": url, "ext": "m4a", "available_at": time.time() + 8 if len(calls) > 1 else int(time.time())}

    monkeypatch.setattr(youtube_service, "_extract_stream", extract)
    monkeypatch.setattr(youtube_service, "_direct_resolve", _no_direct)
    fail_fast = False
    info = asyncio.run(youtube_service.resolve_stream(VID))
    assert calls == [["visionos"]] and info.available_at == 0 and info.expires_at == 1900000000.0

    calls.clear()
    fail_fast = True
    info = asyncio.run(youtube_service.resolve_stream(VID))
    assert calls == [["visionos"], None] and info.available_at > time.time() + 7


def _bounded(calls):
    return all(rng and re.fullmatch(r"bytes=\d+-\d+", rng) for _, rng in calls)


@pytest.mark.parametrize(("rng", "start", "end", "status"), [
    (None, 0, SIZE - 1, 200),
    ("bytes=0-", 0, SIZE - 1, 206),
    ("bytes=1234567-", 1234567, SIZE - 1, 206),
    ("bytes=100-2500000", 100, 2500000, 206),
    ("bytes=-1500000", SIZE - 1500000, SIZE - 1, 206),
])
def test_long_spans_fetched_upstream_in_bounded_pieces(client, upstream, monkeypatch, rng, start, end, status):
    monkeypatch.setattr(stream, "UPSTREAM_SPAN", 700_000)
    r = client.get(f"/api/stream/{VID}", headers={"Range": rng} if rng else {})
    assert r.status_code == status and r.content == BLOB[start : end + 1]
    assert r.headers["content-length"] == str(end - start + 1)
    if status == 206:
        assert r.headers["content-range"] == f"bytes {start}-{end}/{SIZE}"
    assert _bounded(upstream.calls), upstream.calls
    pieces = [c for c in upstream.calls if c[1] != "bytes=0-0"]  # minus the suffix-range size probe
    assert len(pieces) == -(-(end - start + 1) // 700_000)


def test_head_of_long_span_reports_full_length(client, upstream, monkeypatch):
    monkeypatch.setattr(stream, "UPSTREAM_SPAN", 700_000)
    r = client.head(f"/api/stream/{VID}", headers={"Range": "bytes=10-"})
    assert r.status_code == 206 and r.headers["content-length"] == str(SIZE - 10)
    assert r.headers["content-range"] == f"bytes 10-{SIZE - 1}/{SIZE}" and len(upstream.calls) == 1


def test_piece_after_stale_url_reresolves(client, upstream, monkeypatch):
    monkeypatch.setattr(stream, "UPSTREAM_SPAN", 700_000)
    real = upstream.__call__
    seen = []

    def stale_after_first(request):
        seen.append(1)
        if len(seen) == 2 and "fresh" not in str(request.url):
            return reply(403)
        return real(request)

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(stale_after_first))
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-"})
    assert r.status_code == 206 and r.content == BLOB
    assert len(upstream.resolves) == 2 and _bounded(upstream.calls)


def test_client_disconnect_closes_current_and_prefetched_piece(upstream, monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(stream, "UPSTREAM_SPAN", 700_000)
    opened = []

    class Tracked(_Body):
        closed = False

        async def aclose(self):
            self.closed = True

    def handler(request):
        resp = upstream(request)
        resp.stream = Tracked(BLOB[: int(resp.headers.get("content-length", 0))])
        opened.append(resp.stream)
        return resp

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http=http)))

    async def run():
        first = await stream._open_span(request, VID, 0, 699_999, SIZE)
        body = stream._relay_spans(request, VID, first, 700_000, SIZE - 1, SIZE)
        await body.__anext__()  # one chunk read: the piece is far from drained, nothing prefetched
        await asyncio.sleep(0.01)
        assert len(opened) == 1
        got = stream.CHUNK
        while 700_000 - got > stream.NEXT_SPAN_LEAD:  # read on until the piece is nearly drained
            got += len(await body.__anext__())
        await asyncio.sleep(0.01)  # let the prefetch of the next piece land
        await body.aclose()  # then the client goes away

    asyncio.run(run())
    assert len(opened) == 2 and all(s.closed for s in opened)


def test_span_with_another_total_aborts(upstream):
    """A re-resolve mid-stream that lands on another format (other size) must not splice its
    bytes into the body already promised."""
    from types import SimpleNamespace

    http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http=http)))
    with pytest.raises(ExtractionError, match="changed format"):
        asyncio.run(stream._open_span(request, VID, 0, 999, SIZE + 1))


def test_totals_keyed_by_upstream_url(client, upstream):
    """A size learned for one upstream URL is not reused once the video re-resolves elsewhere."""
    client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    old_url = next(iter(stream._totals))
    assert stream._totals[old_url] == SIZE and "old=1" in old_url
    stream._totals[old_url] = SIZE + 999  # pretend the first format had another size
    asyncio.run(stream.url_cache.drop(VID))  # the URL re-resolves (to "fresh")
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=-10"})
    assert r.status_code == 206 and r.content == BLOB[-10:]
    assert r.headers["content-range"] == f"bytes {SIZE - 10}-{SIZE - 1}/{SIZE}"


def test_hanging_fast_client_falls_back_after_time_box(monkeypatch):
    import threading
    import time

    release = threading.Event()
    calls = []

    def extract(video_id, extractor_args):
        client = extractor_args["youtube"].get("player_client")
        calls.append(client)
        if client == ["visionos"]:
            release.wait(10)
        return {"url": "https://rr1.googlevideo.com/videoplayback?expire=1900000000", "ext": "m4a"}

    monkeypatch.setattr(youtube_service, "_extract_stream", extract)
    monkeypatch.setattr(youtube_service, "_direct_resolve", _no_direct)
    monkeypatch.setattr(youtube_service, "FAST_RESOLVE_SECONDS", 0.2)
    try:
        t0 = time.monotonic()
        info = asyncio.run(youtube_service.resolve_stream(VID))
        assert time.monotonic() - t0 < 2 and calls == [["visionos"], None]
        assert info.expires_at == 1900000000.0
    finally:
        release.set()


def test_resolved_url_survives_restart_via_external_cache(client, upstream):
    client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    stream.url_cache._items.clear()  # a restart loses the in-memory tier
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and upstream.resolves == [VID]


def test_loudness_is_persisted_with_the_url_and_returned_by_prepare(client, upstream, monkeypatch):
    async def loud_resolve(video_id):
        upstream.resolves.append(video_id)
        return StreamInfo(url="https://rr1.googlevideo.com/videoplayback?expire=9999999999", expires_at=9999999999.0, loudness_db=5.71)

    monkeypatch.setattr(youtube_service, "resolve_stream", loud_resolve)
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": 5.71}
    stream.url_cache._items.clear()  # a restart loses the in-memory tier
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": 5.71}
    assert upstream.resolves == [VID]


def test_ytdlp_resolve_gets_loudness_patched_in_the_background(client, upstream, monkeypatch):
    import time

    calls = []

    async def loudness(video_id):
        calls.append(video_id)
        await asyncio.sleep(0.2)  # a slow /player call must not hold up /prepare
        return -3.0

    monkeypatch.setattr(youtube_service, "fetch_loudness", loudness)
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": None}  # not delayed
    for _ in range(100):
        if stream.url_cache._items[VID].loudness_db is not None:
            break
        time.sleep(0.01)
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": -3.0}
    stream.url_cache._items.clear()  # the patched value is persisted too
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": -3.0}
    assert calls == [VID] and upstream.resolves == [VID]


def test_loudness_patch_skips_a_replaced_url(client, upstream, monkeypatch):
    async def loudness(video_id):
        await stream.url_cache.put(video_id, StreamInfo(url="https://rr1.googlevideo.com/other?expire=9999999999", expires_at=9999999999.0))
        return -3.0

    monkeypatch.setattr(youtube_service, "fetch_loudness", loudness)
    asyncio.run(stream._patch_loudness(VID, "https://rr1.googlevideo.com/videoplayback?old=1"))
    assert stream.url_cache._items[VID].loudness_db is None


def test_persisted_row_without_loudness_reads_as_unknown(client):
    from app.external_cache import write_cache

    write_cache("stream-url:old", {"url": "u", "expires_at": 9999999999.0, "content_type": "audio/mp4"})
    info = asyncio.run(stream.StreamUrlCache(persistent=True).get("old"))
    assert info is not None and info.loudness_db is None


def test_persisted_url_respects_expiry_margin(client):
    import time

    from app.external_cache import write_cache

    cache = stream.StreamUrlCache(persistent=True)
    write_cache("stream-url:soon", {"url": "u", "expires_at": time.time() + 200})
    write_cache("stream-url:later", {"url": "u", "expires_at": time.time() + 1000, "content_type": "audio/webm"})
    assert asyncio.run(cache.get("soon")) is None
    later = asyncio.run(cache.get("later"))
    assert later is not None and later.content_type == "audio/webm"


def test_dropped_url_is_gone_from_both_tiers(client):
    cache = stream.StreamUrlCache(persistent=True)
    asyncio.run(cache.put("v", StreamInfo(url="u", expires_at=9999999999.0)))
    asyncio.run(cache.drop("v"))
    cache._items.clear()
    assert asyncio.run(cache.get("v")) is None


def test_stream_and_img_never_gzipped_but_json_is(client, upstream, monkeypatch):
    gz = {"Accept-Encoding": "gzip"}
    r = client.get(f"/api/stream/{VID}", headers={**gz, "Range": "bytes=0-4999"})
    assert r.status_code == 206 and "content-encoding" not in r.headers
    assert r.headers["content-range"].startswith("bytes 0-4999/") and r.headers["content-length"] == "5000"

    async def octet(video_id):  # a type GZipMiddleware's own audio/image exclusions would not catch
        return StreamInfo(url="https://rr1.googlevideo.com/videoplayback?expire=9999999999",
                          expires_at=9999999999.0, content_type="application/octet-stream")

    monkeypatch.setattr(youtube_service, "resolve_stream", octet)
    asyncio.run(stream.url_cache.drop(VID))
    whole = client.get(f"/api/stream/{VID}", headers=gz)
    assert whole.status_code == 200 and "content-encoding" not in whole.headers and len(whole.content) == SIZE
    jpeg = b"\xff\xd8" + b"\x00" * 5000
    client.app.state.http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda req: reply(200, jpeg, {"Content-Type": "image/jpeg"})))
    img = client.get("/api/img", params={"u": "https://i.ytimg.com/vi/x/hq.jpg"}, headers=gz)
    assert img.status_code == 200 and img.content == jpeg and "content-encoding" not in img.headers
    for i in range(10):
        client.post("/api/playlists", json={"name": f"{i}" + "P" * 150})
    j = client.get("/api/playlists", headers=gz)
    assert j.headers.get("content-encoding") == "gzip"


# ------------------------------------------------------------------ image size hint

from app import artwork  # noqa: E402

_YT = "https://i.ytimg.com/vi/abc/hqdefault.jpg?sqp=x&rs=y"


@pytest.mark.parametrize(
    "url,size,first",
    [
        ("https://lh3.googleusercontent.com/a=w544-h544-l90-rj", 1080, "https://lh3.googleusercontent.com/a=w1080-h1080-l90-rj"),
        ("https://lh3.googleusercontent.com/a=w544-h544-l90-rj", 99999, "https://lh3.googleusercontent.com/a=w1200-h1200-l90-rj"),
        ("https://lh3.googleusercontent.com/a=w544-h544-l90-rj", 120, "https://lh3.googleusercontent.com/a=w120-h120-l90-rj"),
        ("https://yt3.ggpht.com/a=s88-c-k", 480, "https://yt3.ggpht.com/a=s480-c-k"),
        (_YT, 1080, "https://i.ytimg.com/vi/abc/maxresdefault.jpg"),
        (_YT, 120, "https://i.ytimg.com/vi/abc/mqdefault.jpg"),
        (_YT, 300, "https://i.ytimg.com/vi/abc/hqdefault.jpg"),
        ("https://coverartarchive.org/release-group/r/front-250", 1080, "https://coverartarchive.org/release-group/r/front-1200"),
        ("https://coverartarchive.org/release-group/r/front-250", 400, "https://coverartarchive.org/release-group/r/front-500"),
        ("https://coverartarchive.org/release-group/r/front-250", 120, "https://coverartarchive.org/release-group/r/front-250"),
        ("https://i1.sndcdn.com/artworks-x-large.jpg", 700, "https://i1.sndcdn.com/artworks-x-t500x500.jpg"),
        ("https://i1.sndcdn.com/artworks-x-t300x300.jpg", 700, "https://i1.sndcdn.com/artworks-x-t500x500.jpg"),
    ],
)
def test_artwork_rewrite(url, size, first):
    out = artwork.candidates(url, size)
    assert out[0] == first and out[-1] == url


def test_artwork_ytimg_chain_and_passthrough():
    assert [u.rsplit("/", 1)[1] for u in artwork.candidates(_YT, 1080)] == [
        "maxresdefault.jpg", "hq720.jpg", "sddefault.jpg", "hqdefault.jpg", "hqdefault.jpg?sqp=x&rs=y",
    ]
    for url in ["https://lh3.googleusercontent.com/plain", "https://i.ytimg.com/vi/a/weird.jpg", "https://evil.com/a=w10-h10"]:
        assert artwork.candidates(url, 1080) == [url]
    assert artwork.candidates(_YT, None) == [_YT]


def test_img_size_hint_fallback_and_allowlist(client, upstream):
    seen = []

    def img(request):
        seen.append(str(request.url))
        if "maxresdefault" in str(request.url) or "hq720" in str(request.url):
            return httpx.Response(404)
        return httpx.Response(200, content=b"\xff\xd8x", headers={"content-type": "image/jpeg"})

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(img))
    r = client.get("/api/img", params={"u": "https://i.ytimg.com/vi/x/hqdefault.jpg", "s": 1080})
    assert r.status_code == 200 and seen[-1].endswith("/sddefault.jpg") and len(seen) == 3
    assert client.get("/api/img", params={"u": "https://evil.com/a.jpg", "s": 1080}).status_code == 400
    assert len(seen) == 3


# ------------------------------------------------------------------ head cache (/prepare)

def _settle():
    """Wait for background head fetches (they run on the TestClient's event loop thread)."""
    import time

    deadline = time.monotonic() + 5
    while stream._head_tasks and time.monotonic() < deadline:
        time.sleep(0.01)


def _prepared(client, upstream):
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": None}
    _settle()
    return len(upstream.calls)


def test_prepare_caches_head_and_serves_probe_from_memory(client, upstream):
    before = _prepared(client, upstream)
    assert upstream.calls[-1][1] == f"bytes=0-{stream.HEAD_BYTES - 1}"
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == BLOB[:2]
    assert r.headers["content-range"] == f"bytes 0-1/{SIZE}" and r.headers["content-length"] == "2"
    assert r.headers["accept-ranges"] == "bytes" and r.headers["content-type"] == "audio/mp4"
    assert len(upstream.calls) == before  # no upstream request for the probe


@pytest.mark.parametrize(("rng", "start", "end", "status"), [
    (None, 0, SIZE - 1, 200),
    ("bytes=0-", 0, SIZE - 1, 206),
    ("bytes=100-262143", 100, 262143, 206),
    ("bytes=262143-262145", 262143, 262145, 206),
    ("bytes=1000-300000", 1000, 300000, 206),
    ("bytes=262144-", 262144, SIZE - 1, 206),
    ("bytes=-500", SIZE - 500, SIZE - 1, 206),
])
def test_head_cache_bytes_match_upstream(client, upstream, monkeypatch, rng, start, end, status):
    monkeypatch.setattr(stream, "UPSTREAM_SPAN", 1_000_000)
    _prepared(client, upstream)
    r = client.get(f"/api/stream/{VID}", headers={"Range": rng} if rng else {})
    assert r.status_code == status and r.content == BLOB[start : end + 1]
    assert r.headers["content-length"] == str(end - start + 1)
    if status == 206:
        assert r.headers["content-range"] == f"bytes {start}-{end}/{SIZE}"
    else:
        assert "content-range" not in r.headers
    assert _bounded(upstream.calls)


def test_head_cache_head_request_and_416(client, upstream):
    before = _prepared(client, upstream)
    r = client.head(f"/api/stream/{VID}", headers={"Range": "bytes=0-"})
    assert r.status_code == 206 and r.content == b"" and r.headers["content-length"] == str(SIZE)
    assert len(upstream.calls) == before
    assert client.get(f"/api/stream/{VID}", headers={"Range": f"bytes={SIZE}-"}).status_code == 416


def test_head_of_old_url_is_not_used_after_reresolve(client, upstream):
    _prepared(client, upstream)
    head = stream._heads[VID]
    stream._heads[VID] = stream._Head("https://other.googlevideo.com/x", head.total, b"\0" * len(head.data))
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-9"})
    assert r.content == BLOB[:10] and VID not in stream._heads


def test_head_cache_is_bounded(client, upstream, monkeypatch):
    monkeypatch.setattr(stream, "HEAD_CACHE_SIZE", 3)
    for i in range(5):
        client.post(f"/api/stream/vid{i:08d}/prepare")
        _settle()
    assert list(stream._heads) == [f"vid{i:08d}" for i in (2, 3, 4)]


def test_failed_head_fetch_leaves_relay_working(client, upstream):
    upstream.fail_with = 500
    assert client.post(f"/api/stream/{VID}/prepare").json() == {"ok": True, "loudnessDb": None}
    _settle()
    assert VID not in stream._heads and not stream._head_tasks
    upstream.fail_with = None
    r = client.get(f"/api/stream/{VID}", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == BLOB[:2]


def test_resolve_on_play_id_streams_its_match(client, upstream, monkeypatch):
    """Downloads fetch /api/stream/<catalog id>: the server serves the resolved match's audio."""
    from app import schemas as s
    from app.routers import imports

    async def resolve(track_id):
        assert track_id == "itunes:123"
        return s.Track(id=VID, video_id=VID, source="ytmusic", title="Song", original_title="Song", artist="A")

    monkeypatch.setattr(imports, "resolve_track", resolve)
    r = client.get("/api/stream/itunes:123", headers={"Range": "bytes=0-1"})
    assert r.status_code == 206 and r.content == BLOB[:2]
    assert upstream.resolves == [VID]
