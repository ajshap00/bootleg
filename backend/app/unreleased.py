"""Artist page "Unreleased": fan uploads and leaks credited to the artist, minus released songs,
junk versions and duplicates. See docs/API.md "Artist unreleased".

`GET /api/artist/{browseId}/unreleased` answers within about 5 s: the searches run concurrently and
whatever is not back by the deadline keeps running and is kept in memory for the next request
(the client refetches once when `degraded`). The artist's released-song titles come from YT Music
(the artist's Songs playlist plus every album/single tracklist), cached 7 days; until that set is
complete the answer is `degraded`.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import timedelta
from difflib import SequenceMatcher
from typing import Any

from . import attribution
from . import schemas as s
from . import spotify_match as sm
from . import youtube_service as yt
from .attribution import Evidence
from .cache import BoundedDict
from .db import run_db
from .external_cache import read_cache, write_cache
from .titles import _RX_AI, _RX_FAN

log = logging.getLogger("bootleg.unreleased")

SEARCH_SECONDS = 4.0  # all unreleased searches together, after the artist lookup
MIN_SEARCH_SECONDS = 2.5
TOTAL_SECONDS = 5.0
ARTIST_SECONDS = 2.5  # both tries of the artist lookup together
RESULT_TTL = 600.0  # a finished search is reused for 10 min (late results serve the refetch)
FAILURE_TTL = 20.0  # a failed search is not retried sooner (the client keeps asking meanwhile)
# A search that failed this many times in a row counts as answered (nothing found), so the shelf
# stops waiting for it; any success resets the count.
MAX_SEARCH_FAILURES = 3
RELEASED_TTL = timedelta(days=7)
RELEASED_CACHE_VERSION = 1
RELEASED_CONCURRENCY = 2
RELEASED_MAX_RELEASES = 80
RELEASED_CALL_SECONDS = 15.0
SONGS_LIMIT = 500
LIMIT = 25
SNIPPET_SECONDS = 60
SAME_LENGTH_SECONDS = 10
SAME_LENGTH_SHARE = 0.1  # an upload with a longer intro/outro is still the same song
FUZZY = 0.9

# ---------------------------------------------------------------- pure rules

# Not a recording of the song as the artist made it. Reuses spotify_match's junk words and version
# kinds and titles.py's fan-made/AI words; the rest are fan-upload formats seen in the wild.
_JUNK_KINDS = {"sped_up", "slowed", "karaoke"}  # "cover"/"instrumental" also name songs: qualifier only
# Fan-upload formats, junk anywhere in the title.
_UPLOAD_JUNK = re.compile(
    r"lyrics?\s+(?:on\s+screen|sync|in\s+(?:the\s+)?description)|with\s+lyrics|lyrics?\s+video|"
    r"[\(\[]\s*lyrics?\s*[\)\]]|bass\s*boost(?:ed)?|\bhour\s+loop\b|\b8d\s+audio\b|\bkaraoke\b|"
    r"\b432\s*(?:hz|hertz)\b|\bfull\s+(?:ep|mixtape|tape)\b|\s[-–—]\s*lyrics?\s*$|\bai\s+(?:cover|song|version)\b",
    re.IGNORECASE,
)
# Words that are also song names ("24 Hours", "Cover Girl", "Loop"): junk only in a qualifier,
# "(1 Hour Loop)", "- Cover", "[Extended]".
_QUALIFIER_JUNK = re.compile(
    r"\b\d+\s*hours?\b|\bloop(?:ed)?\b|clean\s+version|\bextended\b|\b8d\b|\bcover\b|\binstrumental\b",
    re.IGNORECASE,
)
_SONG_NAME_WORDS = re.compile(r"how\s+to|instrumental", re.IGNORECASE)  # sm._JUNK words that name songs too


# A different take of a released song: kept even when the title equals a released one.
_ALTERNATE = re.compile(
    r"\b(?:og|demo|early|alt(?:ernate)?|original|first|old|reference|ref|unmastered|rough|v1)\s*"
    r"(?:version|mix|take|cut|draft|verse)?\b",
    re.IGNORECASE,
)
_PLAIN_ALT = re.compile(r"\b(?:og|demo|reference|unmastered)\b", re.IGNORECASE)  # alone they still mark a take
_REMIX_BY = re.compile(r"[\(\[]([^\)\]]*?)\b(?:remix|rmx)\b[^\)\]]*[\)\]]", re.IGNORECASE)
_REMIX_SELF = re.compile(r"^\s*(?:unreleased|official|og|original|leaked?|new|the)?\s*$", re.IGNORECASE)
_SNIPPET = re.compile(r"\bsnippet\b", re.IGNORECASE)
_VISUAL = re.compile(r"\bvisuali[sz]er\b|\bmusic\s+video\b|\bofficial\s+video\b", re.IGNORECASE)


def is_junk(title: str, artist: str) -> bool:
    """Karaoke, lyric videos, sped up/slowed, covers, type beats, loops, someone else's remix..."""
    base, quals = sm._qualifiers(title)
    qual = " | ".join(quals)
    if attribution._REJECT_RE.search(title) or _UPLOAD_JUNK.search(title) or _RX_FAN.search(title) or _RX_AI.search(title):
        return True
    if _QUALIFIER_JUNK.search(qual) or sm._JUNK.search(qual):
        return True
    if (found := sm._JUNK.search(base)) and not _SONG_NAME_WORDS.fullmatch(found.group(0)):
        return True
    if sm.version_flags(title) & _JUNK_KINDS:
        return True
    for m in _REMIX_BY.finditer(title):  # "(Unreleased Remix)" is the artist's; "(DJ X Remix)" is not
        by = m.group(1)
        if not _REMIX_SELF.match(by) and attribution.norm(artist) not in attribution.norm(by):
            return True
    return False


def is_alternate(title: str) -> bool:
    """"(OG version)", "(Demo)", "(early version)": a take that differs from the released one."""
    for chunk in [*sm._GROUP.findall(title), *re.split(r"\s+[-–—]\s+", title)[1:]]:
        if _ALTERNATE.search(chunk) and (re.search(r"version|mix|take|cut|draft|verse", chunk, re.I)
                                         or _PLAIN_ALT.search(chunk)):
            return True
    return False


def song_key(title: str, artist: str) -> str:
    """Comparable song name: brackets, feat., leak words and a leading artist removed."""
    return attribution.title_key(title, artist)


def _keys(title: str, artist: str) -> list[str]:
    """The song key, plus the part before " - " ("Racks - Sorry 4 the Wait") when there is one."""
    out = [song_key(title, artist)]
    parts = re.split(r"\s+[-–—]\s+", title)
    if len(parts) > 1:
        out += [song_key(parts[0], artist), song_key(parts[-1], artist)]
    return [k for k in dict.fromkeys(out) if k]


def _digits(key: str) -> list[str]:
    """"hustlermusik2" -> ["2"]: a sequel is not the released original."""
    return re.findall(r"\d+", key)


def _near(key: str, released: set[str]) -> bool:
    """Any released key within FUZZY similarity (cheap upper bounds first: this runs on the loop)."""
    m = SequenceMatcher(None, autojunk=False)
    m.set_seq2(key)
    digits = _digits(key)
    for r in released:
        if abs(len(r) - len(key)) > 3:
            continue
        m.set_seq1(r)
        if m.real_quick_ratio() >= FUZZY and m.quick_ratio() >= FUZZY and _digits(r) == digits and m.ratio() >= FUZZY:
            return True
    return False


def matches_released(title: str, artist: str, released: set[str]) -> bool:
    for key in _keys(title, artist):
        if key in released:
            return True
        if len(key) >= 6 and _near(key, released):
            return True
    return False


def _is_snippet(t: s.Track) -> bool:
    return bool(_SNIPPET.search(t.original_title or t.title)) or 0 < (t.duration or 0) < SNIPPET_SECONDS


def _rank(t: s.Track, ev: Evidence | None) -> tuple:
    """Best copy first: full song, verified SoundCloud uploader, not a video, most viewed, longest."""
    verified = t.source == "soundcloud" and bool(ev and ev.artist_channel)
    return (not _is_snippet(t), verified, not _VISUAL.search(t.original_title or t.title),
            t.views or 0, t.duration or 0)


def _same_song(a: s.Track, b: s.Track) -> bool:
    """Same key; clearly different lengths (both full songs) mean different versions."""
    if _is_snippet(a) or _is_snippet(b) or not a.duration or not b.duration:
        return True
    return abs(a.duration - b.duration) <= max(SAME_LENGTH_SECONDS, SAME_LENGTH_SHARE * min(a.duration, b.duration))


def select(
    tracks: list[s.Track],
    artist_id: str,
    artist: str,
    released: set[str],
    exclude_ids: set[str],
    evidence: dict[str, Evidence] | None = None,
    limit: int = LIMIT,
) -> list[s.Track]:
    """This artist's uploads (not official songs), junk removed, released songs removed unless an
    alternate take, one copy per song (see `_rank`), most viewed first."""
    evidence = evidence or {}
    groups: dict[str, list[s.Track]] = {}
    for t in tracks:
        title = t.original_title or t.title
        if t.source not in attribution._UPLOADS or t.artist_id != artist_id or t.video_id in exclude_ids:
            continue
        if is_junk(title, artist):
            continue
        alternate = is_alternate(title)
        if not alternate and matches_released(t.title, artist, released):
            continue
        key = song_key(t.title, artist)
        if not key or key == attribution.norm(artist):
            continue
        bucket = groups.setdefault(f"{key}|alt" if alternate else key, [])
        for i, other in enumerate(bucket):
            if _same_song(t, other):
                if _rank(t, evidence.get(t.video_id)) > _rank(other, evidence.get(other.video_id)):
                    bucket[i] = t
                break
        else:
            bucket.append(t)
    best = [t for bucket in groups.values() for t in bucket]
    return sorted(best, key=lambda t: t.views or 0, reverse=True)[:limit]


# ---------------------------------------------------------------- searches (late results kept)

_results: dict[str, tuple[float, Any]] = {}  # key -> (expiry, result or BaseException)
_running: dict[str, asyncio.Task] = {}


_failures: BoundedDict[str, int] = BoundedDict(512)  # search key -> failures in a row


def _remember(key: str, task: asyncio.Task) -> None:
    _running.pop(key, None)
    if task.cancelled():
        return
    exc = task.exception()
    if exc:
        _failures[key] = _failures.get(key, 0) + 1
    else:
        _failures.pop(key, None)
    _results[key] = (time.monotonic() + (FAILURE_TTL if exc else RESULT_TTL), exc or task.result())
    if len(_results) > 500:
        now = time.monotonic()
        for k in [k for k, (exp, _) in _results.items() if exp < now]:
            del _results[k]


def _search(key: str, make) -> asyncio.Task | tuple[Any]:  # noqa: ANN001
    """A finished result (as a 1-tuple), else the running task (started when needed)."""
    hit = _results.get(key)
    if hit and hit[0] > time.monotonic():
        return (hit[1],)
    task = _running.get(key)
    if task is None:
        task = asyncio.ensure_future(make())
        _running[key] = task
        task.add_done_callback(lambda t: _remember(key, t))
    return task


async def _candidates(name: str, box: float = SEARCH_SECONDS) -> tuple[list[s.Track], dict[str, Evidence], bool]:
    """Fan uploads for "<artist> unreleased" / "<artist> leak" (YT Music videos + yt-dlp) and SoundCloud
    "<artist> unreleased", not attributed yet; and whether any search failed or is still running."""
    from . import soundcloud_service  # it imports youtube_service

    queries = [f"{name} unreleased", f"{name} leak"]
    specs: list[tuple[str, str, Any]] = [
        *((f"ytm|{q.lower()}", "ytm", lambda q=q: yt._call("YT Music video search failed", yt._ytm_search_blocking, q, "videos")) for q in queries),
        *((f"ytdlp|{q.lower()}", "ytdlp", lambda q=q: yt._call("YouTube search failed", yt._ytdlp_search_blocking, q, 20)) for q in queries),
        (f"sc|{queries[0].lower()}", "sc", lambda: soundcloud_service.search_with_evidence(queries[0])),
    ]
    found = [_search(key, make) for key, _kind, make in specs]
    running = [f for f in found if isinstance(f, asyncio.Task)]
    if running:
        await asyncio.wait(running, timeout=box)
    degraded = False
    tracks: list[s.Track] = []
    evidence: dict[str, Evidence] = {}
    for (key, kind, _make), f in zip(specs, found):
        if isinstance(f, asyncio.Task):
            if not f.done():
                degraded = True
                log.info("unreleased search %s still running, kept for the next request", key)
                continue
            res = f.exception() if not f.cancelled() else asyncio.CancelledError()
            res = res or f.result()
            if isinstance(res, BaseException):  # failed just now: worth a retry soon
                degraded = True
                log.info("unreleased search %s failed: %s", key, str(res)[:200])
                continue
        else:
            res = f[0]
            if isinstance(res, BaseException):  # failed within FAILURE_TTL: retried after it, up to a limit
                degraded = degraded or _failures.get(key, 0) < MAX_SEARCH_FAILURES
                continue
        pairs = res if kind == "sc" else [
            (t, yt.ytm_evidence(i) if kind == "ytm" else yt.flat_evidence(i))
            for i in res if (t := (yt.track_from_ytm(i, is_song=False) if kind == "ytm" else yt.track_from_flat(i)))
        ]
        for t, ev in pairs:
            if t.id not in evidence:
                tracks.append(t)
                evidence[t.id] = ev
    return tracks, evidence, degraded


# ---------------------------------------------------------------- released songs (cached 7 days)

_released_jobs: dict[str, asyncio.Task[tuple[set[str], bool]]] = {}
# browse id -> (valid until, keys, complete); also partial sets, so failures are not refetched at once
_released_mem: BoundedDict[str, tuple[float, set[str], bool]] = BoundedDict(512)


def _released_key(browse_id: str) -> str:
    return f"released:v{RELEASED_CACHE_VERSION}:{browse_id}"


async def _collect_released(browse_id: str, raw: dict[str, Any], name: str) -> tuple[set[str], bool]:
    """Every song title the artist has on YT Music: the Songs playlist and all album/single
    tracklists; and whether the set is complete enough to cache (songs list read, few failures)."""
    titles: list[str] = []
    failures = 0
    sem = asyncio.Semaphore(RELEASED_CONCURRENCY)

    async def boxed(what: str, fn, *args):  # noqa: ANN001, ANN202
        async with sem:
            return await asyncio.wait_for(yt._call(what, fn, *args), RELEASED_CALL_SECONDS)

    songs_id = (raw.get("songs") or {}).get("browseId")
    if songs_id:
        pid = songs_id[2:] if songs_id.startswith("VL") else songs_id
        try:
            playlist = await boxed("Artist songs failed", lambda: yt._ytmusic().get_playlist(pid, limit=SONGS_LIMIT))
            titles += [i.get("title") or "" for i in playlist.get("tracks") or []]
        except Exception as exc:  # noqa: BLE001 - partial set; the album lists still help
            failures += 1000
            log.info("released songs for %s failed: %s", browse_id, str(exc)[:200])
    (albums, _), (singles, _) = await asyncio.gather(
        yt._artist_releases(raw.get("albums")), yt._artist_releases(raw.get("singles"))
    )
    # A single's title is its song, so only albums and EPs need their tracklist read.
    multi = [*albums, *(r for r in singles if (r.get("type") or "").lower() != "single")]
    ids = list(dict.fromkeys(r.get("browseId") for r in multi if r.get("browseId")))[:RELEASED_MAX_RELEASES]
    titles += [r.get("title") or "" for r in singles]

    async def one(bid: str) -> list[str]:
        nonlocal failures
        for attempt in range(2):  # some album pages fail now and then
            try:
                album = await boxed("Album lookup failed", lambda: yt._ytmusic().get_album(bid))
                break
            except Exception as exc:  # noqa: BLE001
                if attempt:
                    log.info("released tracklist %s failed: %s", bid, str(exc)[:200])
                    failures += 1
                    return []
                await asyncio.sleep(1)
        return [t.get("title") or "" for t in album.get("tracks") or []]

    for chunk in await asyncio.gather(*(one(b) for b in ids)):
        titles += chunk
    return {k for t in titles for k in _keys(t, name)}, failures <= max(1, len(ids) // 4)


async def _build_released(browse_id: str, raw: dict[str, Any], name: str) -> tuple[set[str], bool]:
    keys, complete = await _collect_released(browse_id, raw, name)
    _released_mem[browse_id] = (time.monotonic() + RESULT_TTL, keys, complete)
    if keys and complete:  # a partial set would let re-uploads through for 7 days
        await run_db(write_cache, _released_key(browse_id), {"v": sorted(keys)})
    return keys, complete


async def released_titles(browse_id: str, raw: dict[str, Any], name: str, wait: float) -> tuple[set[str], bool]:
    """(song keys, complete). Cached 7 days; otherwise built in the background (single flight) and
    the artist page's own songs and singles are used meanwhile."""
    hit = await run_db(read_cache, _released_key(browse_id), RELEASED_TTL)
    if hit is not None:
        return set(hit["v"]), True
    mem = _released_mem.get(browse_id)
    if mem and mem[0] > time.monotonic():
        return mem[1], mem[2]
    job = _released_jobs.get(browse_id)
    if job is None:
        job = asyncio.create_task(_build_released(browse_id, raw, name))
        _released_jobs[browse_id] = job
        job.add_done_callback(lambda t: (_released_jobs.pop(browse_id, None), t.cancelled() or t.exception()))
    else:
        wait = 0  # a refetch does not wait again on a build that is already running
    if wait:
        await asyncio.wait([job], timeout=wait)
    if job.done() and not job.cancelled() and job.exception() is None:
        return job.result()
    shown = [i.get("title") or "" for i in (raw.get("songs") or {}).get("results") or []]
    shown += [i.get("title") or "" for i in (raw.get("singles") or {}).get("results") or []]
    return {k for t in shown for k in _keys(t, name)}, False


# ---------------------------------------------------------------- endpoint

_raw_cache: BoundedDict[str, tuple[float, tuple[dict[str, Any], bool]]] = BoundedDict(256)
_raw_jobs: dict[str, asyncio.Task[tuple[dict[str, Any], bool]]] = {}
_inflight: dict[str, asyncio.Task[tuple[list[s.Track], bool]]] = {}


def _raw_job(browse_id: str) -> asyncio.Task[tuple[dict[str, Any], bool]]:
    """The running artist lookup for `browse_id`, started when none is: the artist page and this
    shelf share one YT call. A success is kept in `_raw_cache`; a failure is not."""
    task = _raw_jobs.get(browse_id)
    if task is not None and task.get_loop() is asyncio.get_running_loop():
        return task
    task = asyncio.ensure_future(yt._call("Artist lookup failed", yt._artist_or_channel_blocking, browse_id))
    _raw_jobs[browse_id] = task

    def done(t: asyncio.Task[tuple[dict[str, Any], bool]]) -> None:
        if _raw_jobs.get(browse_id) is t:
            del _raw_jobs[browse_id]
        if not t.cancelled() and t.exception() is None:
            _raw_cache[browse_id] = (time.monotonic() + RESULT_TTL, t.result())

    task.add_done_callback(done)
    return task


async def fetch_artist_raw(browse_id: str) -> tuple[dict[str, Any], bool]:
    """A fresh `(raw artist page, is_channel)` for the artist page (joins a lookup already running);
    it also serves this shelf's next request from `_raw_cache`."""
    return await asyncio.shield(_raw_job(browse_id))


async def artist_raw(browse_id: str, seconds: float) -> tuple[dict[str, Any], bool]:
    """`(raw artist page, is_channel)` from the last lookup while fresh, else joining or starting
    one (shared with the artist page build). Raises ExtractionError, also after `seconds`."""
    hit = _raw_cache.get(browse_id)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    try:
        return await asyncio.wait_for(asyncio.shield(_raw_job(browse_id)), seconds)
    except TimeoutError as exc:
        raise yt.ExtractionError("Artist lookup failed", "timed out") from exc


async def artist_unreleased(browse_id: str) -> tuple[list[s.Track], bool]:
    """(tracks, degraded). Concurrent calls for one artist share a run."""
    task = _inflight.get(browse_id)
    if task is None or task.get_loop() is not asyncio.get_running_loop():
        task = asyncio.create_task(_artist_unreleased(browse_id))
        _inflight[browse_id] = task
        task.add_done_callback(lambda t: _inflight.pop(browse_id) if _inflight.get(browse_id) is t else None)
    return await asyncio.shield(task)


async def _artist_unreleased(browse_id: str) -> tuple[list[s.Track], bool]:
    started = time.monotonic()
    try:
        raw, is_channel = await artist_raw(browse_id, ARTIST_SECONDS)
    except yt.ExtractionError:  # YT Music hiccups now and then: one retry within the budget
        try:
            raw, is_channel = await artist_raw(browse_id, max(1.0, ARTIST_SECONDS - (time.monotonic() - started)))
        except yt.ExtractionError as exc:
            log.info("unreleased: artist %s lookup failed: %s", browse_id, exc.message)
            return [], True
    if is_channel:  # a plain channel: its page lists uploads, there is no artist to credit
        return [], False
    name = raw.get("name") or ""
    known = {attribution.norm(name): (name, browse_id)}
    # The whole answer aims at about TOTAL_SECONDS; the searches get what the lookup left, at least MIN.
    box = max(MIN_SEARCH_SECONDS, min(SEARCH_SECONDS, TOTAL_SECONDS - (time.monotonic() - started)))
    (tracks, evidence, searches_degraded), (released, complete) = await asyncio.gather(
        _candidates(name, box), released_titles(browse_id, raw, name, box))
    log.info("unreleased %s: %d candidates, released set %d (%s), %.1fs", name, len(tracks), len(released),
             "complete" if complete else "partial", time.monotonic() - started)
    tracks = await attribution.attribute(tracks, evidence, known=known, prefer_known=True)
    top_ids = {i.get("videoId") for i in (raw.get("songs") or {}).get("results") or [] if i.get("videoId")}
    # ~20 ms of fuzzy matching for a big artist: off the event loop.
    out = await asyncio.to_thread(select, tracks, browse_id, name, released, top_ids, evidence)
    # Pending (the client asks again) while a search or the released-songs build is still running or
    # due a retry; a finished but partial released set is the answer, not a reason to keep asking.
    released_running = (job := _released_jobs.get(browse_id)) is not None and not job.done()
    return out, searches_degraded or released_running
