"""Credit plain-YouTube tracks (fan uploads, leaks) to the real artist.

`candidates()` is pure: it reads a title / channel / description and returns artist names in
order of trust. `attribute()` confirms them with a YT Music `artists` search (exact normalized
name match), cached in `ExternalCache` for 30 days, misses included.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from collections import OrderedDict
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from . import schemas as s
from .db import run_db
from .external_cache import read_cache, write_cache
from .titles import clean_channel, primary_artist
from .unofficial_match import norm

log = logging.getLogger("bootleg.attribution")

TTL = timedelta(days=30)
CONCURRENCY = 4
MAX_PENDING = 64  # queued lookups; more are dropped (the next request schedules them again)
LOOKUP_SECONDS = 10.0  # one YT Music artist search
MAX_CANDIDATE_LEN = 40

# Not a song by the named artist: production beats in their style, reaction videos.
_REJECT_RE = re.compile(r"\btype\s*beats?\b|\breact(?:s|ion|ing)?\b", re.IGNORECASE)
_LEADING_TAGS_RE = re.compile(r"^\s*(?:[\[\(【][^\]\)】]*[\]\)】]\s*)+")
_DASH_RE = re.compile(r"\s+[-–—−]\s+|\s*[–—]\s*")
# "Lil Wayne Unreleased Song", "Lil Wayne's unreleased song", "Lil Wayne Leak".
_LEADING_NAME_RE = re.compile(
    r"^([^\-–—|()\[\]]{2,40}?)(?:'s|’s)?\s+(?:unreleased|leak(?:ed)?|snippet|new\s+song|freestyle|cdq|demo)\b",
    re.IGNORECASE,
)
_BY_RE = re.compile(r"\bby\s+([^()\[\]|\-–—]+)", re.IGNORECASE)
_PROD_BEFORE_RE = re.compile(r"(?:prod(?:uced)?\.?|beat|video|edit(?:ed)?|mix(?:ed)?|uploaded)\s*$", re.IGNORECASE)
_DESC_ARTIST_RE = re.compile(r"^\s*(?:artists?|performed by|song by)\s*[:\-–]\s*(.+?)\s*$", re.IGNORECASE | re.MULTILINE)
_HASHTAG_RE = re.compile(r"#(\w{3,40})")
_GENERIC_TAGS = {
    "unreleased", "leak", "leaked", "leaks", "music", "rap", "hiphop", "newmusic", "trap", "rnb", "shorts",
    "short", "viral", "fyp", "explore", "snippet", "song", "songs", "lyrics", "typebeat", "beat", "beats",
    "cdq", "og", "free", "unreleasedmusic", "rapper", "newsong", "audio", "remix",
}
_QUOTES = "\"'“”‘’`"


_UPLOADS = ("youtube", "soundcloud")  # sources whose artist text is an uploader, not a credit


@dataclass(frozen=True)
class Evidence:
    """What the source knew about a video besides its title."""

    channel: str = ""
    description: str = ""
    artist_channel: bool = False  # YT Music lists the uploader as an artist


def _clean_name(raw: str) -> str:
    name = primary_artist(raw.strip().strip(_QUOTES).strip())
    return re.sub(r"(?:'s|’s)$", "", name).strip()


def candidates(title: str, channel: str = "", description: str = "", artist_channel: bool = False) -> list[str]:
    """Artist names worth confirming, most trusted first. Empty for type beats and reactions."""
    title = title or ""
    if _REJECT_RE.search(title):
        return []
    text = _LEADING_TAGS_RE.sub("", title).strip()
    found: list[str] = []
    parts = _DASH_RE.split(text, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        found.append(parts[0])
    if m := _LEADING_NAME_RE.match(text):
        found.append(m.group(1))
    for m in _BY_RE.finditer(text):
        if not _PROD_BEFORE_RE.search(text[: m.start()]):
            found.append(m.group(1))
    found += _DESC_ARTIST_RE.findall(description or "")
    tags = [t for t in _HASHTAG_RE.findall(f"{title}\n{description or ''}") if t.lower() not in _GENERIC_TAGS]
    found += tags[:3]
    if channel:
        cleaned = clean_channel(channel)
        if artist_channel or cleaned != channel.strip():  # YT Music artist, "- Topic" or VEVO
            found.append(cleaned)
    out: list[str] = []
    seen: set[str] = set()
    for raw in found:
        name = _clean_name(raw)
        key = norm(name)
        if len(key) < 2 or len(name) > MAX_CANDIDATE_LEN or key in seen:
            continue
        seen.add(key)
        out.append(name)
    return out


_TITLE_NOISE_RE = re.compile(
    r"[\(\[【][^\)\]】]*[\)\]】]|\b(?:unreleased|leak(?:ed)?|snippet|cdq|hq|og|full|version|song|audio)\b",
    re.IGNORECASE,
)


def title_key(title: str, artist: str = "") -> str:
    """Dedupe key for one song across uploads: brackets, leak words and a leading artist removed."""
    key = norm(_TITLE_NOISE_RE.sub(" ", re.split(r"\s+(?:feat|ft|featuring)\b", title or "", flags=re.IGNORECASE)[0]))
    lead = norm(artist)
    if lead and key.startswith(lead) and len(key) > len(lead):
        key = key[len(lead):]
    return key


# ---------------------------------------------------------------- confirmation

Match = tuple[str, str]  # (canonical name, browseId)
_MISSING: Any = object()
_inflight: dict[str, asyncio.Task[Match | None]] = {}
_sem_state: tuple[asyncio.AbstractEventLoop, asyncio.Semaphore] | None = None


def _sem() -> asyncio.Semaphore:
    global _sem_state
    loop = asyncio.get_running_loop()
    if _sem_state is None or _sem_state[0] is not loop:
        _sem_state = (loop, asyncio.Semaphore(CONCURRENCY))
    return _sem_state[1]


async def _search_artists(name: str) -> list[s.ArtistSummary]:
    from . import youtube_service as yt  # youtube_service imports this module

    return await yt.search_artists(name)


def _cached(key: str) -> Any:
    """Cached match, None for a cached miss, `_MISSING` when not cached (or unreadable)."""
    try:
        hit = read_cache(key, TTL)
    except Exception:
        return _MISSING
    if hit is None:
        return _MISSING
    v = hit.get("v")
    return (v["name"], v["id"]) if v else None


def _cached_many(keys: list[str]) -> dict[str, Any]:
    return {k: _cached(k) for k in keys}


async def _confirm(name: str) -> Match | None:
    """Cached exact-name artist lookup. Raises when YT Music fails (nothing cached then)."""
    key = f"attr:artist:{norm(name)}"
    hit = await run_db(_cached, key)
    if hit is not _MISSING:
        return hit
    async with _sem():
        try:
            results = await asyncio.wait_for(_search_artists(name), LOOKUP_SECONDS)
        except Exception as exc:
            log.warning("artist lookup for %r failed: %s", name, str(exc)[:200] or type(exc).__name__)
            raise
    match = next((a for a in results if norm(a.name) == norm(name)), None)
    await run_db(write_cache, key, {"v": {"name": match.name, "id": match.browse_id} if match else None})
    return (match.name, match.browse_id) if match else None


def _lookup(key: str, name: str) -> None:
    if key not in _inflight and len(_inflight) < MAX_PENDING:
        task = asyncio.create_task(_confirm(name))
        _inflight[key] = task
        task.add_done_callback(lambda t: (_inflight.pop(key, None), t.cancelled() or t.exception()))


def _evidence_candidates(t: s.Track, ev: Evidence | None) -> list[str]:
    ev = ev or Evidence()
    return candidates(t.original_title or t.title, ev.channel, ev.description, ev.artist_channel)


# Evidence seen when SoundCloud tracks were mapped (verified uploader / publisher artist), so a
# track recorded later from a client payload (history, likes, playlists) is credited the same way.
_REMEMBERED_MAX = 5000
_remembered: OrderedDict[str, Evidence] = OrderedDict()


def remember(video_id: str, ev: Evidence) -> None:
    _remembered[video_id] = ev
    _remembered.move_to_end(video_id)
    while len(_remembered) > _REMEMBERED_MAX:
        _remembered.popitem(last=False)


def resolve_name(name: str) -> Match | None:
    """Cache-only: the confirmed YT Music artist for an artist name, if a lookup already found one."""
    hit = _cached(f"attr:artist:{norm(name)}") if norm(name) else None
    return hit if hit and hit is not _MISSING else None


def resolve_names(names: list[str]) -> dict[str, Match | None]:
    """Cache-only `resolve_name` for many names in a few queries; keys are `norm(name)`."""
    from datetime import datetime, timezone

    from sqlmodel import Session, col, select

    from .db import get_engine
    from .models import ExternalCache

    keys = {f"attr:artist:{k}": k for k in {norm(n) for n in names} if k}
    out: dict[str, Match | None] = {k: None for k in keys.values()}
    todo = list(keys)
    now = datetime.now(timezone.utc)
    with Session(get_engine()) as session:
        for i in range(0, len(todo), 500):
            rows = session.exec(select(ExternalCache).where(col(ExternalCache.key).in_(todo[i:i + 500]))).all()
            for row in rows:
                fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
                if now - fetched > TTL:
                    continue
                v = json.loads(row.value_json).get("v")
                if v:
                    out[keys[row.key]] = (v["name"], v["id"])
    return out


def _pinned(cands: list[str], resolved: dict[str, Any], known: dict[str, Match]) -> Match | None:
    """The first `known` candidate, unless an earlier candidate is already confirmed as someone else."""
    for name in cands:
        key = norm(name)
        if key in known:
            return known[key]
        r = resolved[key]
        if r is not _MISSING and r is not None:
            return None
    return None


async def attribute(
    tracks: list[s.Track],
    evidence: dict[str, Evidence] | None = None,
    *,
    known: dict[str, Match] | None = None,
    prefer_known: bool = False,
) -> list[s.Track]:
    """Return `tracks` with plain-YouTube ones credited to a confirmed artist. Never raises.

    Cache-only: it never waits on the network. A track's first uncached candidate is looked up
    in the background (4 at a time, deduped) so a later request finds it cached. `known` maps
    normalized names to matches the caller already trusts (the artist page's own artist).
    A candidate not resolved yet blocks the ones after it, so an unsure first guess never hands
    the track to a later one. With `prefer_known`, a `known` candidate wins over earlier ones that
    are not resolved yet (the artist page's own unreleased search, where the artist is expected).
    """
    evidence = evidence or {}
    try:
        resolved: dict[str, Any] = dict(known or {})
        cands_by_track: list[list[str]] = []
        for t in tracks:
            ev = evidence.get(t.video_id) or _remembered.get(t.video_id)
            cands_by_track.append(_evidence_candidates(t, ev) if t.source in _UPLOADS else [])
        todo = list({norm(n) for cands in cands_by_track for n in cands} - resolved.keys())
        if todo:  # one thread hop for the whole page, never a database read on the event loop
            cached = await run_db(_cached_many, [f"attr:artist:{k}" for k in todo])
            resolved.update({k: cached[f"attr:artist:{k}"] for k in todo})
        out: list[s.Track] = []
        for t, cands in zip(tracks, cands_by_track):
            match = None
            if prefer_known and (pinned := _pinned(cands, resolved, known or {})):
                out.append(t.model_copy(update={"artist": pinned[0], "artist_id": pinned[1]}))
                continue
            for name in cands:
                key = norm(name)
                r = resolved[key]
                if r is _MISSING:
                    _lookup(key, name)
                    break
                if r is not None:
                    match = r
                    break
            out.append(t.model_copy(update={"artist": match[0], "artist_id": match[1]}) if match else t)
        return out
    except Exception as exc:  # attribution is best effort; the page must still load
        log.warning("attribution failed: %s", exc)
        return tracks


async def attribute_one(track: s.Track) -> s.Track:
    """For tracks recorded to history/likes: credit a plain-YouTube track from its title.

    Runs even when the track has an artistId: a YT Music video carries its uploader's id,
    which for a fan upload is not the artist. A miss or an uncached name leaves the track
    unchanged (the background lookup fills the cache for the next play).
    """
    if track.source not in _UPLOADS:
        return track
    return (await attribute([track]))[0]


# ---------------------------------------------------------------- backfill of stored tracks

BACKFILL_DELAY = 60.0  # after startup, so it never competes with the first requests
BACKFILL_PAUSE = 1.0  # between YT Music lookups: low priority, gentle on YouTube
BACKFILL_MAX_LOOKUPS = 200  # per run (each process start); cached answers are free


async def backfill(delay: float = BACKFILL_DELAY, pause: float = BACKFILL_PAUSE) -> int:
    """Credit stored upload tracks (YouTube, SoundCloud) that have no artistId, so old history
    merges into the right artist in stats. Runs in the background; never raises. Returns the
    number of tracks updated."""
    from sqlmodel import Session, select

    from .db import get_engine
    from .models import TrackRow
    from .tracks_repo import parse_track

    def stored_uploads() -> list[tuple[str, s.Track]]:
        with Session(get_engine()) as session:
            rows = session.exec(select(TrackRow)).all()
            todo = [(r.id, parse_track(r.data)) for r in rows]
        return [(i, t) for i, t in todo if t is not None and not t.artist_id and t.source in _UPLOADS]

    def credit(track_id: str, match: Match) -> bool:
        with Session(get_engine()) as session:
            row = session.get(TrackRow, track_id)
            if row is None:
                return False
            fresh = parse_track(row.data)
            if fresh is None:
                return False
            row.data = fresh.model_copy(update={"artist": match[0], "artist_id": match[1]}).model_dump_json(by_alias=True)
            session.add(row)
            session.commit()
            return True

    await asyncio.sleep(delay)
    updated = lookups = 0
    try:
        for track_id, t in await run_db(stored_uploads):
            match = None
            for name in _evidence_candidates(t, _remembered.get(t.video_id)):
                hit = await run_db(_cached, f"attr:artist:{norm(name)}")
                if hit is _MISSING:
                    if lookups >= BACKFILL_MAX_LOOKUPS:
                        break
                    lookups += 1
                    try:
                        hit = await _confirm(name)
                    except Exception:  # noqa: BLE001 - YT Music down: try again next start
                        return updated
                    await asyncio.sleep(pause)
                if hit is not None:
                    match = hit
                    break
            if match and await run_db(credit, track_id, match):
                updated += 1
    except Exception as exc:  # noqa: BLE001 - best effort
        log.warning("attribution backfill stopped: %s", exc)
    if updated:
        log.info("attribution backfill credited %d stored tracks", updated)
    return updated
