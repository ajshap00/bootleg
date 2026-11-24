"""Serve SoundCloud HLS renditions as one seekable file with exact Range support.

SoundCloud streams most uploads only as HLS (fMP4 AAC segments, or raw MP3 segments). There is
no ffmpeg here, so the segments are concatenated behind the init segment into one file under
`<data>/sc-cache/`. Start-up cost is small because the total size is known before any audio is
downloaded: the playlist is read and every segment is HEADed in parallel (about 0.4 s for 200
segments), so the response carries an exact Content-Length and any byte offset maps to a segment.
A Range request fetches the segments it covers first (Chromium reads the file's tail right away
to learn the duration; a seek jumps to the middle); a background fill downloads the rest, 4 at
a time. The init segment is rewritten so players know the duration without scanning: the
`mvhd`/`tkhd`/`mdhd` durations (0 in SoundCloud's files) are set, an `mehd` box is added, and
one `sidx` indexing every segment follows the `moov` (each segment's own `sidx` becomes `free`),
so players learn duration and seek points from the first bytes.

Finished files are kept (LRU, `CACHE_CAP` bytes in total); partial files are deleted at startup,
and at most `MAX_IDLE` unfinished, unread entries (prepared but never played) stay open.
Progressive MP3 uploads do not come here: `stream.py` relays them like YouTube audio.
"""
from __future__ import annotations

import asyncio
import bisect
import logging
import os
import re
import struct
import time
from collections.abc import AsyncIterator
from pathlib import Path

from fastapi import HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from . import soundcloud_service as sc
from .cache import BoundedDict
from .config import settings
from .youtube_service import StreamInfo

log = logging.getLogger("bootleg.sc_stream")

CACHE_CAP = 2 * 1024**3
FILL_CONCURRENCY = 6  # background segment fetches across ALL tracks (readers' own segments skip the queue)
FILL_GRACE = 30.0  # a fill with no reader for this long pauses (the partial file stays for a resume)
MAX_SIDX_REFS = 0xFFFF  # sidx reference_count is 16 bits; longer renditions get no single index
READ_AHEAD = 3  # segments requested ahead of the one a reader waits for
PREPARE_SEGMENTS = 3
MAX_IDLE = 8  # unfinished entries nobody reads (prepared, never played) kept open
CHUNK = 64 * 1024
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_EXT = {"audio/mp4": ".m4a", "audio/mpeg": ".mp3"}
_TYPES = {v: k for k, v in _EXT.items()}


# ---------------------------------------------------------------- init segment rewrite

def _boxes(data: bytes, start: int = 0, end: int | None = None) -> list[tuple[bytes, int, int]]:
    """(type, offset, size) of the boxes in data[start:end]."""
    end = len(data) if end is None else end
    out = []
    pos = start
    while pos + 8 <= end:
        size, kind = struct.unpack(">I4s", data[pos:pos + 8])
        if size < 8 or pos + size > end:
            raise ValueError("bad box size")
        out.append((kind, pos, size))
        pos += size
    return out


def _box(kind: bytes, payload: bytes) -> bytes:
    return struct.pack(">I4s", 8 + len(payload), kind) + payload


def _field(box: bytes | bytearray, off: int, width: int) -> None:
    """Raise ValueError unless box[off:off + width] lies inside the box."""
    if off < 0 or off + width > len(box):
        raise ValueError("box too short")


def _set_duration(box: bytes, kind: bytes, duration_of: dict[bytes, int]) -> bytes:
    """Write the duration field of an mvhd/tkhd/mdhd box (version 0 or 1) in place (same size)."""
    b = bytearray(box)
    _field(b, 8, 1)
    v1 = b[8] == 1
    if kind == b"tkhd":
        off = 8 + 4 + (16 if v1 else 8) + 8
    else:  # mvhd, mdhd: version/flags, times, timescale, duration
        off = 8 + 4 + (16 if v1 else 8) + 4
    value = duration_of[kind]
    _field(b, off, 8 if v1 else 4)
    if v1:
        b[off:off + 8] = struct.pack(">Q", value)
    else:
        b[off:off + 4] = struct.pack(">I", min(value, 0xFFFFFFFF))
    return bytes(b)


def _timescale(box: bytes) -> int:
    _field(box, 8, 1)
    off = 8 + 4 + (16 if box[8] == 1 else 8)
    _field(box, off, 4)
    return struct.unpack(">I", box[off:off + 4])[0]


def _track_id(tkhd: bytes) -> int:
    _field(tkhd, 8, 1)
    off = 8 + 4 + (16 if tkhd[8] == 1 else 8)
    _field(tkhd, off, 4)
    return struct.unpack(">I", tkhd[off:off + 4])[0]


def _child(data: bytes, parent: tuple[int, int], kind: bytes) -> tuple[int, int]:
    return next((o, n) for k, o, n in _boxes(data, parent[0] + 8, sum(parent)) if k == kind)


def _movie_duration(data: bytes) -> int:
    """The mvhd duration of a file's moov (for validating a rewrite)."""
    moov = next((o, n) for k, o, n in _boxes(data) if k == b"moov")
    o, n = _child(data, moov, b"mvhd")
    box = data[o:o + n]
    _field(box, 8, 1)
    v1 = box[8] == 1
    off = 8 + 4 + (16 if v1 else 8) + 4
    _field(box, off, 8 if v1 else 4)
    return struct.unpack(">Q" if v1 else ">I", box[off:off + (8 if v1 else 4)])[0]


def _rebuild(data: bytes, start: int, end: int, duration_of: dict[bytes, int], mehd: bytes) -> bytes:
    out = b""
    for kind, off, size in _boxes(data, start, end):
        box = data[off:off + size]
        if kind in (b"trak", b"mdia"):
            out += _box(kind, _rebuild(data, off + 8, off + size, duration_of, mehd))
        elif kind == b"mvex":
            inner = _rebuild(data, off + 8, off + size, duration_of, mehd)
            has_mehd = any(k == b"mehd" for k, _, _ in _boxes(data, off + 8, off + size))
            out += _box(kind, inner if has_mehd else mehd + inner)
        elif kind in duration_of:
            out += _set_duration(box, kind, duration_of)
        else:
            out += box
    return out


def _segment_sidx(segment: bytes | None) -> tuple[int, int] | None:
    """(timescale, earliest presentation time) from a segment's own `sidx`, if it has one."""
    try:
        for kind, off, _size in _boxes(segment or b""):
            if kind == b"sidx":
                version = segment[off + 8]  # type: ignore[index]
                ts = struct.unpack(">I", segment[off + 16:off + 20])[0]  # type: ignore[index]
                fmt = ">Q" if version else ">I"
                ept = struct.unpack(fmt, segment[off + 20:off + (28 if version else 24)])[0]  # type: ignore[index]
                return ts, ept
    except (ValueError, struct.error, IndexError):
        return None
    return None


def neutralize_sidx(segment: bytes) -> bytes:
    """Rename a segment's own top-level `sidx` boxes to `free` (same size, so offsets hold).

    The file's single `sidx` (after the `moov`) then indexes every segment: players read the
    index once instead of hopping through every segment's box chain before playing.
    """
    try:
        boxes = _boxes(segment)
    except ValueError:
        return segment
    if not any(kind == b"sidx" for kind, _, _ in boxes):
        return segment
    out = bytearray(segment)
    for kind, off, _size in boxes:
        if kind == b"sidx":
            out[off + 4:off + 8] = b"free"
    return bytes(out)


def rewrite_init(init: bytes, durations: list[float], sizes: list[int], first_segment: bytes | None = None) -> bytes:
    """Init segment for the assembled file (see module doc): real durations in `mvhd`/`tkhd`/`mdhd`,
    an `mehd` box, and one `sidx` after the `moov` indexing every segment (sizes from the HEADs,
    durations from EXTINF; timescale and start time from the first segment's own `sidx`).

    Segments must go through `neutralize_sidx`: with their own `sidx` boxes left in, Chromium
    took the first one as the whole index and reported only 10 s. Without the single index its
    `loadedmetadata` came after 2.3-2.6 s for a cold 33-minute mix (0.66 s with it).

    Returns `init` unchanged when it does not look like a single-track fMP4 init segment.
    """
    try:
        return _rewrite(init, durations, sizes, first_segment)
    except (StopIteration, ValueError, struct.error, IndexError, OverflowError) as exc:
        log.warning("init rewrite skipped (%s): serving the original init segment", exc)
        return init


def _rewrite(init: bytes, durations: list[float], sizes: list[int], first_segment: bytes | None) -> bytes:
    top = _boxes(init)
    moov = next((off, size) for kind, off, size in top if kind == b"moov")
    inner = _boxes(init, moov[0] + 8, sum(moov))
    mvhd = next(init[o:o + n] for k, o, n in inner if k == b"mvhd")
    traks = [(o, n) for k, o, n in inner if k == b"trak"]
    if len(traks) != 1:
        raise ValueError(f"{len(traks)} tracks")
    tkhd_at = _child(init, traks[0], b"tkhd")
    tkhd = init[tkhd_at[0]:sum(tkhd_at)]
    mdhd_at = _child(init, _child(init, traks[0], b"mdia"), b"mdhd")
    movie_ts, media_ts = _timescale(mvhd), _timescale(init[mdhd_at[0]:sum(mdhd_at)])
    if not movie_ts or not media_ts:
        raise ValueError("zero timescale")
    total = sum(durations)
    movie_dur = round(total * movie_ts)
    duration_of = {b"mvhd": movie_dur, b"tkhd": movie_dur, b"mdhd": round(total * media_ts)}
    mehd = _box(b"mehd", struct.pack(">II", 0, min(movie_dur, 0xFFFFFFFF)))
    moov_new = _box(b"moov", _rebuild(init, moov[0] + 8, sum(moov), duration_of, mehd))
    sidx = b""
    if 0 < len(sizes) <= MAX_SIDX_REFS:
        sidx_ts, ept = _segment_sidx(first_segment) or (media_ts, 0)
        refs = b"".join(
            struct.pack(">III", size & 0x7FFFFFFF, round(d * sidx_ts), 0x90000000)  # starts with SAP type 1
            for size, d in zip(sizes, durations)
        )
        sidx = _box(b"sidx", struct.pack(">IIIQQHH", 1 << 24, _track_id(tkhd), sidx_ts, ept, 0, 0, len(sizes)) + refs)
    out = b"".join(moov_new + sidx if kind == b"moov" else init[off:off + size] for kind, off, size in top)
    # Validate before anything is written: the result must parse and carry the new duration.
    if _movie_duration(out) not in (movie_dur, min(movie_dur, 0xFFFFFFFF)):
        raise ValueError("rewritten moov does not read back")
    return out


def has_index(header: bytes) -> bool:
    """Did the rewrite add the single top-level sidx (then segments' own sidx must be neutralized)?"""
    try:
        return any(kind == b"sidx" for kind, _, _ in _boxes(header))
    except ValueError:
        return False


# ---------------------------------------------------------------- cache directory

_dir_ready = False


def cache_dir() -> Path:
    """`<data>/sc-cache`, created on first use; partial files left by a previous run are removed."""
    global _dir_ready
    path = settings.data_dir / "sc-cache"
    if not _dir_ready:
        path.mkdir(parents=True, exist_ok=True)
        for leftover in path.glob("*.part"):
            leftover.unlink(missing_ok=True)
        _dir_ready = True
    return path


def _final_path(track_id: str) -> Path | None:
    num = sc.sc_id(track_id)
    for ext in _EXT.values():
        p = cache_dir() / f"{num}{ext}"
        if p.is_file():
            return p
    return None


_open_files: dict[Path, int] = {}  # finished files currently being served


def _evict(incoming: int) -> None:
    """Delete least recently used finished files until `incoming` more bytes fit under CACHE_CAP.

    `.part` files (tracks being assembled) count toward the cap but are never deleted here;
    neither are finished files an entry or a response is still using."""
    in_use = {e.final for e in _entries.values()} | {p for p, n in _open_files.items() if n > 0}
    entries = [(p, p.stat()) for p in cache_dir().iterdir() if p.suffix in _TYPES or p.suffix == ".part"]
    used = sum(st.st_size for _, st in entries)
    for p, st in sorted(((p, st) for p, st in entries if p.suffix in _TYPES), key=lambda x: x[1].st_mtime):
        if used + incoming <= CACHE_CAP:
            break
        if p in in_use:
            continue
        used -= st.st_size
        p.unlink(missing_ok=True)


# ---------------------------------------------------------------- entries

class Entry:
    """One track being assembled: a sparse `.part` file plus per-segment fetch state."""

    def __init__(self, track_id: str, plan: sc.HlsPlan) -> None:
        self.track_id = track_id
        self.plan = plan
        self.content_type = plan.content_type
        self.header = rewrite_init(plan.init, plan.durations, plan.sizes, plan.prefetched.get(0)) if plan.init else b""
        self.indexed = has_index(self.header)
        self.offsets: list[int] = []
        pos = len(self.header)
        for size in plan.sizes:
            self.offsets.append(pos)
            pos += size
        self.total = pos
        num = sc.sc_id(track_id)
        self.part = cache_dir() / f"{num}.part"
        self.final = cache_dir() / f"{num}{_EXT.get(self.content_type, '.m4a')}"
        _evict(self.total)
        self.fd = os.open(self.part, os.O_RDWR | os.O_CREAT | os.O_TRUNC, 0o644)
        os.ftruncate(self.fd, self.total)
        os.pwrite(self.fd, self.header, 0)
        self.done = [False] * len(plan.sizes)
        self.tasks: dict[int, asyncio.Task[None]] = {}
        self.fill_task: asyncio.Task[None] | None = None
        self.readers = 0
        self.last_read = time.monotonic()
        self.complete = False
        self._replan_lock = asyncio.Lock()
        self._plan_gen = 0

    # -- fetching

    async def ensure(self, i: int) -> None:
        """Segment i is on disk (fetch it, or join the fetch already running)."""
        if self.done[i]:
            return
        task = self.tasks.get(i)
        if task is None:
            task = asyncio.ensure_future(self._fetch(i))
            self.tasks[i] = task
            task.add_done_callback(lambda t, i=i: self._fetched(i, t))
        await asyncio.shield(task)  # a disconnecting reader must not cancel a shared fetch

    def _fetched(self, i: int, task: asyncio.Task[None]) -> None:
        if self.tasks.get(i) is task:
            del self.tasks[i]
        if not task.cancelled():
            task.exception()  # retrieved; a failed segment is retried by the next ensure

    def prefetch(self, i: int) -> None:
        if 0 <= i < len(self.done) and not self.done[i] and i not in self.tasks:
            fut = asyncio.ensure_future(self.ensure(i))
            fut.add_done_callback(lambda f: f.cancelled() or f.exception())

    async def _fetch(self, i: int) -> None:
        data = self.plan.prefetched.pop(i, None)
        if data is None:
            gen = self._plan_gen
            try:
                data = await sc.get_bytes(self.plan.urls[i])
            except sc.SoundCloudError as exc:
                if not exc.expired:
                    raise
                await self._replan(gen)
                data = await sc.get_bytes(self.plan.urls[i])
        if len(data) != self.plan.sizes[i]:
            raise sc.SoundCloudError(f"SoundCloud segment {i} changed size")
        if self.indexed:
            data = neutralize_sidx(data)
        await asyncio.to_thread(os.pwrite, self.fd, data, self.offsets[i])
        self.done[i] = True
        if all(self.done) and not self.complete:
            self._finish()

    async def _replan(self, gen: int) -> None:
        """Segment URLs expired: re-sign once (concurrent callers share it) and map by index."""
        async with self._replan_lock:
            if gen != self._plan_gen:
                return
            fresh = await sc.hls_plan(self.track_id)
            if fresh.sizes != self.plan.sizes:
                raise sc.SoundCloudError("SoundCloud rendition changed while downloading")
            self.plan = fresh
            self._plan_gen += 1

    def start_fill(self) -> None:
        if self.fill_task is None or (self.fill_task.done() and not self.complete):
            self.fill_task = asyncio.ensure_future(self._fill())
            self.fill_task.add_done_callback(lambda t: t.cancelled() or t.exception())

    def _abandoned(self) -> bool:
        return self.readers == 0 and time.monotonic() - self.last_read > FILL_GRACE

    async def _fill(self) -> None:
        """Download the remaining segments through the global slots; pause when nobody listens."""

        async def one(i: int) -> None:
            if self.done[i] or self._abandoned():
                return
            async with _fill_slots():
                if not self.done[i] and not self._abandoned():
                    await self.ensure(i)

        results = await asyncio.gather(*(one(i) for i in range(len(self.done))), return_exceptions=True)
        failed = [r for r in results if isinstance(r, BaseException)]
        if failed:
            log.warning("SoundCloud fill of %s: %d segments failed: %s", self.track_id, len(failed), failed[0])

    def _finish(self) -> None:
        self.complete = True
        os.replace(self.part, self.final)  # open fds (readers) keep working across the rename
        log.info("SoundCloud %s cached (%d bytes)", self.track_id, self.total)
        self._release()

    def _release(self) -> None:
        if self.complete and self.readers == 0 and _entries.get(self.track_id) is self:
            del _entries[self.track_id]
            os.close(self.fd)

    # -- reading

    def lease(self) -> Lease:
        """A reader reference with its own fd, taken before the response is handed out, so the
        fill finishing (or idle trimming) cannot close the file under a response not yet started."""
        self.readers += 1
        self.last_read = time.monotonic()
        return Lease(self, os.dup(self.fd))

    def _unlease(self) -> None:
        self.readers -= 1
        self.last_read = time.monotonic()
        self._release()

    async def iter_range(self, lease: Lease, first: int, last: int) -> AsyncIterator[bytes]:
        self.start_fill()
        try:
            pos = first
            while pos <= last:
                if pos < len(self.header):
                    end = min(last, len(self.header) - 1)
                    yield self.header[pos:end + 1]
                    pos = end + 1
                    continue
                seg = bisect.bisect_right(self.offsets, pos) - 1
                for ahead in range(seg + 1, seg + 1 + READ_AHEAD):
                    self.prefetch(ahead)
                await self.ensure(seg)
                seg_end = min(last, self.offsets[seg] + self.plan.sizes[seg] - 1)
                while pos <= seg_end:
                    n = min(CHUNK, seg_end - pos + 1)
                    yield os.pread(lease.fd, n, pos)
                    pos += n
        finally:
            lease.release()


class Lease:
    """One response's hold on an entry (or a finished file): released exactly once, from the body's
    `finally`, the response's background task, or garbage collection if the body never ran."""

    def __init__(self, entry: Entry | None, fd: int, path: Path | None = None) -> None:
        self.entry, self.fd, self.path, self._open = entry, fd, path, True
        if path is not None:
            _open_files[path] = _open_files.get(path, 0) + 1

    def release(self) -> None:
        if not self._open:
            return
        self._open = False
        os.close(self.fd)
        if self.path is not None:
            left = _open_files.get(self.path, 1) - 1
            if left > 0:
                _open_files[self.path] = left
            else:
                _open_files.pop(self.path, None)
        if self.entry is not None:
            self.entry._unlease()

    def __del__(self) -> None:
        self.release()


_slots: tuple[asyncio.AbstractEventLoop, asyncio.Semaphore] | None = None


def _fill_slots() -> asyncio.Semaphore:
    """The process-wide background-fill semaphore (one per event loop: tests run several)."""
    global _slots
    loop = asyncio.get_running_loop()
    if _slots is None or _slots[0] is not loop:
        _slots = (loop, asyncio.Semaphore(FILL_CONCURRENCY))
    return _slots[1]


_entries: dict[str, Entry] = {}
_creating: dict[str, asyncio.Future[Entry]] = {}
_kinds: BoundedDict[str, str] = BoundedDict(4096)  # track id -> "hls" | "progressive" (the best rendition does not change)
_kind_inflight: dict[str, asyncio.Future[tuple[str, StreamInfo | None]]] = {}
_progressive: dict[str, StreamInfo] = {}  # resolved while deciding the kind; handed to the relay


async def _coalesce(table: dict, key: str, factory):  # noqa: ANN001, ANN202
    fut = table.get(key)
    if fut is None:
        fut = asyncio.ensure_future(factory())
        table[key] = fut
        fut.add_done_callback(lambda f: (table.pop(key, None) if table.get(key) is f else None,
                                         f.cancelled() or f.exception()))
    return await asyncio.shield(fut)


async def _entry(track_id: str) -> Entry:
    """The live entry for a track, creating it (one plan per track even when requests race)."""
    entry = _entries.get(track_id)
    if entry is not None:
        return entry

    async def create() -> Entry:
        _trim_idle()
        plan = await sc.hls_plan(track_id)
        made = Entry(track_id, plan)
        _entries[track_id] = made
        return made

    return await _coalesce(_creating, track_id, create)


def _trim_idle() -> None:
    """Close the oldest unfinished entries with no reader and no fetch running (beyond MAX_IDLE):
    tracks that were only prepared (hover, upcoming) must not pin fds and `.part` files forever."""
    idle = [e for e in _entries.values()
            if not e.complete and not e.readers and not e.tasks and (e.fill_task is None or e.fill_task.done())]
    for e in idle[:max(len(idle) - MAX_IDLE + 1, 0)]:
        del _entries[e.track_id]
        os.close(e.fd)
        e.part.unlink(missing_ok=True)


async def is_hls(track_id: str) -> bool:
    """Is this track served from the HLS cache (True) or relayed as progressive MP3 (False)?"""
    if track_id in _entries or _final_path(track_id):
        return True
    kind = _kinds.get(track_id)
    if kind is None:
        kind, info = await _coalesce(_kind_inflight, track_id, lambda: sc.stream_kind(track_id))
        _kinds[track_id] = kind
        if info is not None:
            _progressive[track_id] = info
    return kind == "hls"


async def progressive_info(track_id: str) -> StreamInfo:
    """Stream info for the relay: the one resolved by `is_hls` if unused, else a fresh resolve."""
    info = _progressive.pop(track_id, None)
    return info if info is not None else await sc.resolve_progressive(track_id)


async def prepare(track_id: str) -> None:
    """Plan the track and fetch its first segments (not the whole file: hover-prepares are cheap)."""
    if _final_path(track_id):
        return
    entry = await _entry(track_id)
    await asyncio.gather(*(entry.ensure(i) for i in range(min(PREPARE_SEGMENTS, len(entry.done)))))


# ---------------------------------------------------------------- HTTP

def _parse_range(header: str | None, total: int) -> tuple[int, int] | Response | None:
    """(first, last) for a single satisfiable range, a 416 Response, or None (serve everything)."""
    m = _RANGE_RE.match(header.strip()) if header else None
    if m is None or not (m.group(1) or m.group(2)):
        return None
    a, b = m.groups()
    if a:
        first, last = int(a), int(b) if b else total - 1
        if first > last or first >= total:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{total}"})
        return first, min(last, total - 1)
    suffix = int(b)
    if suffix == 0 or total == 0:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{total}"})
    return max(total - suffix, 0), total - 1


async def _file_body(lease: Lease, first: int, last: int) -> AsyncIterator[bytes]:
    try:
        pos = first
        while pos <= last:
            chunk = await asyncio.to_thread(os.pread, lease.fd, min(CHUNK, last - pos + 1), pos)
            if not chunk:
                return
            pos += len(chunk)
            yield chunk
    finally:
        lease.release()


async def serve(request: Request, track_id: str) -> Response:
    """GET/HEAD for an HLS-backed track, from the finished file or the entry being assembled.

    The file (or entry) is opened here, before the response is returned: the body reads through
    the lease's own fd, so eviction, renames and the entry closing its fd cannot affect it."""
    path = None if track_id in _entries else _final_path(track_id)
    entry: Entry | None = None
    lease: Lease | None = None
    if path is not None:
        try:
            lease = Lease(None, os.open(path, os.O_RDONLY), path)
        except FileNotFoundError:  # evicted just now: assemble it again
            path = None
    if lease is not None:
        total = os.fstat(lease.fd).st_size
        content_type = _TYPES[path.suffix]  # type: ignore[union-attr]
        os.utime(lease.fd)  # LRU
    else:
        entry = await _entry(track_id)
        total, content_type = entry.total, entry.content_type
    rng = _parse_range(request.headers.get("range"), total)
    if isinstance(rng, Response) or request.method == "HEAD" or total == 0:
        if lease is not None:
            lease.release()
    if isinstance(rng, Response):
        return rng
    first, last = rng if rng else (0, total - 1)
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": content_type,
        "Content-Length": str(last - first + 1),
        "Cache-Control": "private, max-age=3600",
    }
    if rng:
        headers["Content-Range"] = f"bytes {first}-{last}/{total}"
    status = 206 if rng else 200
    if request.method == "HEAD":
        return Response(status_code=status, headers=headers)
    if total == 0:
        raise HTTPException(502, "empty SoundCloud stream")
    if entry is not None:
        if entry.complete and _entries.get(track_id) is not entry:  # finished and closed meanwhile
            return await serve(request, track_id)
        lease = entry.lease()
        body = entry.iter_range(lease, first, last)
    else:
        body = _file_body(lease, first, last)  # type: ignore[arg-type]
    return StreamingResponse(body, status_code=status, headers=headers, background=BackgroundTask(lease.release))
