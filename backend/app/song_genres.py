"""Song-level genres for the genre mixes, from Last.fm track tags with an artist-level fallback.

Resolution (`resolve`, from cached data; `song_genres` also fetches):
- Last.fm track top tags: tags with a count of at least KEEP_RATIO of the top tag's are mapped
  through `genre_taxonomy.canonical` (non-genre tags drop out), weight = count / top count (aliases
  of one genre merge by max). Any mapped genre -> source "track".
- Otherwise the artist: Last.fm artist top tags mapped the same way, else the MusicBrainz artist
  genres (`genres.cached`, weight 1.0, 0.9, ... in their order), at ARTIST_WEIGHT -> source "artist".
- Nothing known -> None (untagged).

Fit (`fits`): a song fits genre G when a track-level genre is G or a descendant of G with weight
>= FIT_MIN. Artist-level genres only ever count as their top-level genre, and only for a top-level
G, with weight >= FIT_MIN * ARTIST_WEIGHT: an artist fallback can put a song in a hip hop mix, never
in trap / pop rap / drill.

Storage: the Last.fm answers themselves (`lastfm`, per song key and per artist), so a taxonomy
change applies without new lookups.

Background tagging (`run_forever`, only with a Last.fm key): explore candidates that refreshes queue
(`enqueue`) first, then a scan of every user's top TOP_SONGS played / liked songs (For You's
familiar order) without a fresh track row, again after RESCAN. Calls go through Last.fm's rate
limit (4 a second); a failure pauses ERROR_PAUSE and the song waits for the next scan. Results are
in the DB, so a restart resumes where the last run stopped (the scan skips tagged songs).
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from dataclasses import dataclass

from . import genre_taxonomy as tx
from . import genres, lastfm
from .db import run_db
from .titles import primary_artist
from .unofficial_match import norm

log = logging.getLogger("bootleg.song_genres")

KEEP_RATIO = 0.2  # a tag counts when its count is at least this share of the top tag's
FIT_MIN = 0.3  # a track-level genre puts a song in a mix from this weight up
ARTIST_WEIGHT = 0.5  # artist-level genres weigh this much of a track tag
BACKFILL = True  # tests turn the background tagging off
TOP_SONGS = 1500  # per user, best first
MAX_FRONT = 500  # queued explore candidates
RESCAN = 24 * 3600.0
IDLE = 3600.0
ERROR_PAUSE = 60.0

Genres = list[tuple[str, float]]


@dataclass(frozen=True)
class SongGenres:
    genres: tuple[tuple[str, float], ...]  # (genre id, weight), heaviest first
    source: str  # "track" | "artist"


def map_tags(tags: list[tuple[str, int]] | None) -> Genres:
    """Raw (tag, count) pairs -> [(genre id, weight)], heaviest first."""
    if not tags:
        return []
    top = max(c for _n, c in tags)
    if top <= 0:
        return []
    out: dict[str, float] = {}
    for name, count in tags:
        if count < KEEP_RATIO * top:
            continue
        g = tx.canonical(name)
        if g:
            out[g] = max(out.get(g, 0.0), round(count / top, 3))
    return sorted(out.items(), key=lambda kv: (-kv[1], kv[0]))


def _mb_mapped(names: list[str] | None) -> Genres:
    out: dict[str, float] = {}
    for i, name in enumerate(names or []):
        g = tx.canonical(name)
        if g and g not in out:
            out[g] = round(max(1.0 - 0.1 * i, 0.5), 3)
    return list(out.items())


def resolve(track_tags: list[tuple[str, int]] | None, artist_tags: list[tuple[str, int]] | None,
            mb_genres: list[str] | None) -> SongGenres | None:
    """A song's genres from what is known: track tags, else the artist's (Last.fm, then MusicBrainz)."""
    mapped = map_tags(track_tags)
    if mapped:
        return SongGenres(tuple(mapped), "track")
    artist = map_tags(artist_tags) or _mb_mapped(mb_genres)
    if artist:
        return SongGenres(tuple((g, round(w * ARTIST_WEIGHT, 3)) for g, w in artist), "artist")
    return None


def fits(genre: str, sg: SongGenres | None) -> bool:
    """The strict mix rule (see the module doc). Untagged songs fit nothing."""
    if sg is None:
        return False
    if sg.source == "track":
        return any(w >= FIT_MIN and tx.within(g, genre) for g, w in sg.genres)
    floor = FIT_MIN * ARTIST_WEIGHT  # the same bar as a track tag, at artist weight
    return tx.is_top_level(genre) and any(w >= floor and tx.root(g) == genre for g, w in sg.genres)


def counted(sg: SongGenres | None) -> Genres:
    """What a song adds to a user's genre distribution: its track genres, or its artist genres as
    their top-level genre only."""
    if sg is None:
        return []
    if sg.source == "track":
        return list(sg.genres)
    out: dict[str, float] = {}
    for g, w in sg.genres:
        out[tx.root(g)] = max(out.get(tx.root(g), 0.0), w)
    return list(out.items())


def cached_many(items: list[tuple[str, str]]) -> dict[str, SongGenres | None]:
    """Sync, cache-only: (artist, title) pairs -> {lastfm.song_key: SongGenres or None}."""
    keys = {lastfm.song_key(a, t): (a, t) for a, t in items}
    names = list(dict.fromkeys(primary_artist(a) for a, _t in keys.values()))
    track = lastfm.read_many([lastfm.track_cache_key(a, t) for a, t in keys.values()]) if keys else {}
    artist = lastfm.read_many([lastfm.artist_cache_key(n) for n in names]) if names else {}
    mb = genres.cached(names) if names else {}
    out: dict[str, SongGenres | None] = {}
    for k, (a, t) in keys.items():
        name = primary_artist(a)
        out[k] = resolve(track.get(lastfm.track_cache_key(a, t)), artist.get(lastfm.artist_cache_key(name)),
                         mb.get(norm(name)))
    return out


async def tag(artist: str, title: str) -> None:
    """Fetch (or read) a song's Last.fm track tags, and its artist's when the track has no genre tag.
    Raises lastfm.LastfmError."""
    tags = await lastfm.track_top_tags(artist, title)
    if not map_tags(tags):
        await lastfm.artist_top_tags(artist)


async def song_genres(artist: str, title: str) -> Genres:
    """[(genre, weight)] of a song, looking it up on Last.fm first when a key is set and it is not
    cached (a Last.fm failure falls back to what is cached)."""
    if lastfm.enabled():
        try:
            await tag(artist, title)
        except lastfm.LastfmError as exc:
            log.info("song genres for %r / %r: %s", artist, title, exc)
    hit = (await run_db(cached_many, [(artist, title)])).get(lastfm.song_key(artist, title))
    return list(hit.genres) if hit else []


# ---------------------------------------------------------------- background tagging

_front: deque[tuple[str, str]] = deque()
_front_keys: set[str] = set()
_wake: asyncio.Event | None = None
_scan: list[tuple[str, str]] = []
_scan_at = float("-inf")
_scanned_once = False
_worker: asyncio.Task[None] | None = None


def _event() -> asyncio.Event:
    global _wake
    if _wake is None:
        _wake = asyncio.Event()
    return _wake


def enqueue(items: list[tuple[str, str]]) -> None:
    """Queue (artist, title) songs for tagging ahead of the scan (explore candidates)."""
    if not (BACKFILL and lastfm.enabled()):
        return
    for a, t in items:
        k = lastfm.song_key(a, t)
        if k in _front_keys or len(_front) >= MAX_FRONT or not a.strip() or not t.strip():
            continue
        _front.append((a, t))
        _front_keys.add(k)
    if _front and _wake is not None:
        _wake.set()


def settled() -> bool:
    """True when nothing is left to tag for the users' top songs (or there is no Last.fm key)."""
    return not (BACKFILL and lastfm.enabled()) or (_scanned_once and not _scan)


def untagged(items: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Songs without a fresh track row, or with one that maps to nothing and no artist row."""
    keys = {lastfm.track_cache_key(a, t): (a, t) for a, t in items}
    track = lastfm.read_many(list(keys))
    names = {lastfm.artist_cache_key(a): a for a, t in items}
    artist = lastfm.read_many(list(names))
    out = []
    for k, (a, t) in keys.items():
        tags = track.get(k)
        if tags is None or (not map_tags(tags) and artist.get(lastfm.artist_cache_key(a)) is None):
            out.append((a, t))
    return out


def _top_songs() -> list[tuple[str, str]]:
    """Every user's top TOP_SONGS played / liked songs (For You's familiar order), untagged only."""
    from sqlmodel import Session, select

    from .db import get_engine
    from .models import User
    from .routers import home  # late: the router imports most of the app

    with Session(get_engine()) as session:
        users = list(session.exec(select(User.id).order_by(User.id)).all())
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for uid in users:
        fams, _g = home._familiar(uid, home._mine_of(uid))
        for f in fams[:TOP_SONGS]:
            pair = (f.track.artist or f.name, f.track.title)
            k = lastfm.song_key(*pair)
            if k not in seen:
                seen.add(k)
                out.append(pair)
    return untagged(out)


async def _next() -> tuple[str, str] | None:
    global _scan, _scan_at, _scanned_once
    if _front:
        job = _front.popleft()
        _front_keys.discard(lastfm.song_key(*job))
        return job
    if not _scan and time.monotonic() - _scan_at >= RESCAN:
        _scan_at = time.monotonic()
        try:
            _scan = await run_db(_top_songs)
            log.info("song genres: %d songs to tag", len(_scan))
        finally:  # a failed scan counts as done too: For You must not stay "partial" all day
            _scanned_once = True
    return _scan.pop(0) if _scan else None


async def run_forever() -> None:
    """Tag songs one at a time at Last.fm's rate limit (see the module doc)."""
    if not (BACKFILL and lastfm.enabled()):
        return
    wake = _event()
    done = 0
    while True:
        try:
            job = await _next()
        except Exception:  # noqa: BLE001 - a scan failing must not kill the worker
            log.exception("song genres: scan failed")
            job = None
        if job is None:
            wake.clear()
            try:
                await asyncio.wait_for(wake.wait(), IDLE)
            except asyncio.TimeoutError:
                pass
            continue
        try:
            await tag(*job)
            done += 1
            if done % 250 == 0:
                log.info("song genres: %d songs tagged this run, %d left in the scan", done, len(_scan))
        except lastfm.LastfmError as exc:
            log.info("song genres: %s", exc)
            await asyncio.sleep(ERROR_PAUSE)
        except Exception as exc:  # noqa: BLE001 - one bad song must not stop the worker
            log.warning("song genres: tagging failed: %s", type(exc).__name__)


def start() -> asyncio.Task[None] | None:
    global _worker
    if not (BACKFILL and lastfm.enabled()):
        return None
    _event()
    _worker = asyncio.create_task(run_forever())
    return _worker


def cancel() -> None:
    if _worker is not None:
        _worker.cancel()


def reset() -> None:
    """Forget queued work (tests)."""
    global _scan, _scan_at, _scanned_once, _wake
    _front.clear()
    _front_keys.clear()
    _scan = []
    _scan_at = float("-inf")
    _scanned_once = False
    _wake = None
