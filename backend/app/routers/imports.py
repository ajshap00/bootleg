"""Playlist and history imports: YouTube / YT Music URLs, SoundCloud sets, Spotify (Exportify) CSV,
Google Takeout (YouTube playlists, watch history), Apple Music (playlist exports, play activity)."""
from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import PurePath
from urllib.parse import parse_qs, urlparse

from fastapi import APIRouter, Depends, File, UploadFile
from pydantic import Field
from sqlmodel import Session

from .. import catalog_merge as cm
from .. import external_imports as xi
from .. import itunes
from .. import schemas as s
from .. import soundcloud_service as sc
from .. import spotify_catalog as spc
from .. import spotify_match as sm
from .. import spotify_enrich
from .. import spotify_history as sh
from .. import stream
from .. import youtube_service as yt
from ..auth import CurrentUser, DbSession, current_user
from ..cache import BoundedDict
from ..db import get_engine, run_db
from ..errors import ApiError
from ..external_cache import read_cache, write_cache
from ..models import Playlist
from ..overrides import apply_overrides
from ..tracks_repo import fill_missing_artwork, load_tracks, playlist_full
from .playlists import insert_tracks

router = APIRouter(prefix="/api/import", dependencies=[Depends(current_user)])
resolve_router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
MAX_CSV = 5 * 1024 * 1024
MAX_ROWS = 1000
CONCURRENCY = 4
CACHE_TTL = timedelta(days=30)
RETRY_SECONDS = 1.0
# "No match" is remembered briefly, in memory: a `spotify:` stream resolves again on every Range
# request, and each would otherwise rerun the whole search cascade. After a failed search only
# for a moment, so an upstream blip does not leave the track unplayable.
MISS_TTL = 600.0
MISS_FAILED_TTL = 30.0
_match_misses: BoundedDict[str, float] = BoundedDict(4096)  # cache key -> monotonic expiry
log = logging.getLogger("bootleg.imports")


class UrlBody(s.Camel):
    url: str = Field(min_length=1)


class CommitBody(s.Camel):
    name: str = Field(min_length=1, max_length=200)
    tracks: list[s.Track]


def playlist_id_from_url(url: str) -> str | None:
    url = url.strip()
    if re.fullmatch(r"(?:PL|OLAK5uy_|RD|UU|LL|FL)[A-Za-z0-9_-]{8,}", url):
        return url
    parsed = urlparse(url)
    if parsed.hostname and "youtu" in parsed.hostname:
        ids = parse_qs(parsed.query).get("list")
        if ids:
            return ids[0]
    return None


def _create(session, user_id: int | None, name: str, tracks: list[s.Track]) -> s.Playlist:  # noqa: ANN001
    pl = Playlist(user_id=user_id, name=name.strip() or "Imported playlist")  # type: ignore[arg-type]
    session.add(pl)
    session.flush()
    insert_tracks(session, pl, tracks, None)
    session.commit()
    session.refresh(pl)
    return playlist_full(session, pl)


# ---------------------------------------------------------------- matching cascade


@dataclass
class MatchResult:
    match: s.Track | None = None
    confidence: float = 0.0
    alternatives: list[s.Track] = field(default_factory=list)


Strategy = tuple[str, Callable[[], Awaitable[list[s.Track]]]]


def strategies(row: sm.CsvRow, mode: str) -> list[Strategy]:
    """Searches to try in order. mode "full" (Spotify rows, gone videos) or "songs" (official-song upgrade)."""
    query = sm.query_for(row)
    out: list[Strategy] = []
    if row.local and mode == "full":
        # Leaks live on SoundCloud and YouTube, not streaming: uploads first (SoundCloud before
        # YouTube), then songs in case it was released since.
        out += [("soundcloud", lambda: sc.search_tracks(query, 10)), ("videos", lambda: yt.search_videos(query)),
                ("youtube", lambda: yt.search_youtube(query, 10)), ("songs", lambda: yt.search_songs(query))]
        return out
    if mode == "full" and row.isrc:
        out.append(("isrc", lambda: yt.search_songs(row.isrc or "")))
    out.append(("songs", lambda: yt.search_songs(query)))
    multi = len(sm.credited_artists(row.artist)) > 1
    alt = sm.query_for(row, all_artists=True) if multi else sm.clean_title(row.title)
    if alt != query:
        out.append(("songs_alt", lambda: yt.search_songs(alt)))
    if mode == "full":
        out.append(("videos", lambda: yt.search_videos(query)))
        out.append(("soundcloud", lambda: sc.search_tracks(query, 10)))  # before plain YouTube
        out.append(("youtube", lambda: yt.search_youtube(query, 10)))
    return out


def _isrc_verified(row: sm.CsvRow, track: s.Track) -> bool:
    """ISRC searches return unrelated songs too: keep only ones that agree on title, artist and length."""
    title, artist, delta = sm.score_parts(row, track)
    return title >= 0.8 and artist >= 0.9 and (delta is None or delta <= 5)


async def _run(name: str, fn: Callable[[], Awaitable[list[s.Track]]]) -> list[s.Track]:
    """One strategy with a single retry: YT Music fails or answers empty now and then under load."""
    for attempt in (0, 1):
        try:
            found = await fn()
        except yt.ExtractionError:
            if name in ("youtube", "soundcloud") or attempt:  # yt-dlp is often throttled (403): no retry
                raise
        else:
            if found or name != "songs" or attempt:
                return found
        await asyncio.sleep(RETRY_SECONDS)
    return []


# Interactive play path only (`resolve_track`): start the leading YT Music searches at once
# instead of one after another. A context variable, so bulk imports and background matching,
# which never set it, stay sequential (thousands of rows must not triple the YouTube calls).
parallel_cascade: ContextVar[bool] = ContextVar("parallel_cascade", default=False)
PARALLEL_NAMES = frozenset({"isrc", "songs", "songs_alt", "videos"})  # SoundCloud / plain YouTube stay sequential
PARALLEL_MAX = 4


class _SlotsBusy(Exception):
    """A pre-started search found every YouTube slot taken. Not an ExtractionError, so `_run`
    passes it straight up instead of retrying; the cascade runs the strategy again in turn."""


def _no_slot_retry(fn: Callable[[], Awaitable[list[s.Track]]]) -> Callable[[], Awaitable[list[s.Track]]]:
    async def call() -> list[s.Track]:
        try:
            return await fn()
        except yt.SlotsFullError as exc:
            raise _SlotsBusy from exc
    return call


def _prestart(plan: list[Strategy]) -> dict[int, asyncio.Task]:
    """Tasks for the leading run of YT Music strategies (at most PARALLEL_MAX), by plan index."""
    lead = 0
    while lead < min(len(plan), PARALLEL_MAX) and plan[lead][0] in PARALLEL_NAMES:
        lead += 1
    if lead < 2:
        return {}
    return {i: asyncio.ensure_future(_run(name, _no_slot_retry(fn))) for i, (name, fn) in enumerate(plan[:lead])}


async def _outcome(name: str, fn: Callable[[], Awaitable[list[s.Track]]], task: asyncio.Task | None) -> list[s.Track]:
    """A strategy's result: its pre-started task's, else run now. A pre-started call refused because
    every YouTube slot was taken runs again here, in turn, as the sequential cascade would."""
    if task is None:
        return await _run(name, fn)
    try:
        return await task
    except _SlotsBusy:
        return await _run(name, fn)


async def cascade(row: sm.CsvRow, mode: str) -> tuple[MatchResult, bool]:
    """Try strategies until one yields a confident match; rank every candidate seen. Returns (result, any_failed).

    With `parallel_cascade` set, the leading YT Music searches start together, but results are
    still taken strictly in strategy order: a strategy counts only after every earlier one has
    finished and missed the threshold, so the answer is the sequential one, sooner. Searches not
    reached are cancelled."""
    plan = strategies(row, mode)
    started = _prestart(plan) if parallel_cascade.get() else {}
    try:
        return _finish(row, *await _consume(row, plan, started))
    finally:
        left = [t for t in started.values() if not t.done()]
        for task in left:
            task.cancel()
        if left:
            await asyncio.gather(*left, return_exceptions=True)
        for task in started.values():  # retrieve exceptions of tasks never awaited
            if task.done() and not task.cancelled():
                task.exception()


def _finish(row: sm.CsvRow, pool: list[s.Track], failed: bool) -> tuple[MatchResult, bool]:
    ranked = sm.rank(row, pool)
    if not ranked:
        return MatchResult(), failed
    (best, conf), rest = ranked[0], ranked[1:5]
    return MatchResult(best, conf, [t for t, _ in rest]), failed


async def _consume(row: sm.CsvRow, plan: list[Strategy], started: dict[int, asyncio.Task]) -> tuple[list[s.Track], bool]:
    pool: list[s.Track] = []
    failed = False
    errors = ran = 0
    for i, (name, fn) in enumerate(plan):
        ran += 1
        try:
            found = await _outcome(name, fn, started.get(i))
        except Exception as exc:  # noqa: BLE001 - one failed strategy must not sink the row
            log.info("import search %s failed for %r: %s", name, row.title, exc)
            errors += 1
            # A SoundCloud outage alone must not stop YouTube matches from being cached.
            failed = failed or name != "soundcloud"
            continue
        if name == "isrc":
            found = [t for t in found if _isrc_verified(row, t)]
        seen = {t.video_id for t in pool}
        pool += [t for t in found if t.video_id not in seen and not seen.add(t.video_id)]
        ranked = sm.rank(row, pool)
        if ranked and ranked[0][1] >= sm.STOP_THRESHOLD:
            break
    return pool, failed or (ran > 0 and errors == ran)


async def match_row(row: sm.CsvRow, mode: str = "full") -> MatchResult:
    """Cached cascade: a match is reused for 30 days. "No match" is kept only in memory for MISS_TTL
    (MISS_FAILED_TTL after a failed search), and results after a failed search are not stored:
    YT Music answers empty under load, and that must not stick."""
    return (await match_row_ex(row, mode))[0]


async def cached_match(row: sm.CsvRow, mode: str = "full") -> MatchResult | None:
    """The stored match for `row`, without searching (None when not cached)."""
    cached = await run_db(read_cache, sm.cache_key(row, mode), CACHE_TTL)
    if cached is None:
        return None
    return MatchResult(
        s.Track.model_validate(cached["match"]) if cached["match"] else None,
        cached["confidence"],
        [s.Track.model_validate(t) for t in cached["alternatives"]],
    )


async def match_row_ex(row: sm.CsvRow, mode: str = "full") -> tuple[MatchResult, bool]:
    """`match_row`, plus whether a search failed this time (always False for a cached answer)."""
    if row.local and not sm.local_usable(row):
        return MatchResult(), False
    key = sm.cache_key(row, mode)
    expiry = _match_misses.get(key)
    if expiry is not None and time.monotonic() < expiry:
        return MatchResult(), False
    cached = await cached_match(row, mode)
    if cached is not None:
        return cached, False
    result, failed = await cascade(row, mode)
    if result.match and not failed:
        await run_db(write_cache, key, {
            "match": result.match.model_dump(mode="json") if result.match else None,
            "confidence": result.confidence,
            "alternatives": [t.model_dump(mode="json") for t in result.alternatives],
        })
    elif result.match is None:
        _match_misses[key] = time.monotonic() + (MISS_FAILED_TTL if failed else MISS_TTL)
    return result, failed


# ---------------------------------------------------------------- YouTube


async def resolve_item(item: yt.ImportItem) -> tuple[str, s.Track | None]:
    """("kept" | "upgraded" | "replaced" | "missing", track to import)."""
    if item.official_song or (item.track and sm.has_own_version(item.track.original_title)):
        return "kept", item.track
    row = sm.CsvRow(item.title, item.artist, None, item.duration, loose_artist=item.loose_artist)
    try:
        result = await match_row(row, "songs" if item.track else "full")
    except Exception as exc:  # noqa: BLE001 - a lookup failure keeps the original / reports it missing
        log.info("import lookup failed for %r: %s", item.title, exc)
        result = MatchResult()
    if item.track:
        songs = [t for t in [result.match, *result.alternatives] if t and t.source == "ytmusic"]
        best = max(songs, key=lambda t: sm.upgrade_confidence(row, t), default=None)
        if best and sm.upgrade_confidence(row, best) >= sm.UPGRADE_THRESHOLD:
            return "upgraded", best
        return "kept", item.track
    if result.match and result.confidence >= sm.REVIEW_THRESHOLD:
        return "replaced", result.match
    return "missing", None


async def _resolve_items(
    items: list[yt.ImportItem | str], gate: asyncio.Semaphore,
) -> tuple[list[s.Track], s.YoutubeImportReport]:
    """Tracks to import and the report for YouTube playlist entries. A bare string is a video id
    whose lookup is still to do (Takeout playlists); one that cannot be found is reported by id."""

    async def one(item: yt.ImportItem | str) -> tuple[yt.ImportItem | str, str, s.Track | None]:
        if isinstance(item, str):
            async with gate:
                try:
                    found = await yt.video_item(item)
                except Exception as exc:  # noqa: BLE001 - a failed lookup reports the video missing
                    log.info("takeout lookup failed for %s: %s", item, exc)
                    found = None
            if found is None:
                return item, "missing", None
            item = found
        if item.official_song:
            return item, "kept", item.track
        async with gate:
            outcome, track = await resolve_item(item)
        return item, outcome, track

    outcomes = await asyncio.gather(*(one(i) for i in items))
    report = s.YoutubeImportReport()
    tracks: list[s.Track] = []
    for item, outcome, track in outcomes:
        setattr(report, outcome, getattr(report, outcome) + 1)
        if track:
            tracks.append(track)
        if isinstance(item, str):
            report.missing_titles.append(item)
        elif outcome == "upgraded" and track:
            report.upgrades.append(s.ImportChange(original_title=item.title, original=item.track, replacement=track))
        elif outcome == "replaced" and track:
            report.replacements.append(s.ImportChange(original_title=item.title, replacement=track))
        elif outcome == "missing":
            report.missing_titles.append(f"{item.artist} - {item.title}" if item.artist and not item.loose_artist else item.title)
    return tracks, report


@router.post("/youtube", response_model=s.YoutubeImport)
async def import_youtube(body: UrlBody, user: CurrentUser, session: DbSession) -> s.YoutubeImport:
    user_id = user.id
    pid = playlist_id_from_url(body.url)
    if not pid:
        raise ApiError(400, "that does not look like a YouTube or YouTube Music playlist URL")
    title, items = await yt.playlist_items(pid)
    if not items:
        raise ApiError(404, "playlist is empty or private")
    tracks, report = await _resolve_items(list(items), asyncio.Semaphore(CONCURRENCY))
    if not tracks:
        raise ApiError(404, "none of the playlist's videos are available")
    playlist = await run_db(_create, session, user_id, title, tracks)
    return s.YoutubeImport(**playlist.model_dump(), report=report)


MAX_TAKEOUT_FILES = 50


@router.post("/youtube-playlists", response_model=list[s.YoutubeImport])
async def import_youtube_takeout(
    user: CurrentUser, session: DbSession, files: list[UploadFile] = File(...),
) -> list[s.YoutubeImport]:
    """Google Takeout playlist CSVs: one playlist per file that lists videos, named after the file.
    Files without a "Video ID" column (the playlists index) and files with no available video are
    left out; an error is raised only when no playlist could be made."""
    user_id = user.id
    if len(files) > MAX_TAKEOUT_FILES:
        raise ApiError(400, f"too many files (max {MAX_TAKEOUT_FILES})")
    parsed: list[tuple[str, list[str]]] = []
    for f in files:
        raw = await f.read(MAX_CSV + 1)
        if len(raw) > MAX_CSV:
            raise ApiError(413, f"{f.filename or 'a file'} is too large: each CSV must be 5 MB or smaller")
        ids = xi.parse_takeout_playlist(raw)
        if not ids:
            continue
        if len(ids) > MAX_ROWS:
            raise ApiError(400, f"{f.filename or 'a file'} has too many videos (max {MAX_ROWS})")
        parsed.append((xi.takeout_playlist_name(f.filename), ids))
    if not parsed:
        raise ApiError(400, "no videos found: upload the playlist .csv files from Takeout's "
                            "'YouTube and YouTube Music/playlists' folder")
    gate = asyncio.Semaphore(CONCURRENCY)
    results = await asyncio.gather(*(_resolve_items(list(ids), gate) for _, ids in parsed))
    out: list[s.YoutubeImport] = []
    for (name, _), (tracks, report) in zip(parsed, results):
        if tracks:
            playlist = await run_db(_create, session, user_id, name, tracks)
            out.append(s.YoutubeImport(**playlist.model_dump(), report=report))
    if not out:
        raise ApiError(404, "none of the playlists' videos are available")
    return out


# ---------------------------------------------------------------- SoundCloud


def soundcloud_set_url(url: str) -> str | None:
    """The canonical set URL of a soundcloud.com playlist / album link, else None."""
    url = url.strip()
    parsed = urlparse(url if re.match(r"^https?://", url, re.IGNORECASE) else f"https://{url}")
    host = (parsed.hostname or "").lower()
    if host not in ("soundcloud.com", "www.soundcloud.com", "m.soundcloud.com") or "/sets/" not in parsed.path:
        return None
    return f"https://soundcloud.com{parsed.path.rstrip('/')}"


@router.post("/soundcloud", response_model=s.YoutubeImport)
async def import_soundcloud(body: UrlBody, user: CurrentUser, session: DbSession) -> s.YoutubeImport:
    """A SoundCloud set (playlist or album) URL into a playlist of its SoundCloud tracks. Tracks that
    cannot play here (preview-only, blocked) are reported missing; nothing is searched."""
    user_id = user.id
    url = soundcloud_set_url(body.url)
    if not url:
        raise ApiError(400, "that does not look like a SoundCloud playlist link (soundcloud.com/<user>/sets/<name>)")
    try:
        title, tracks, missing = await sc.resolve_set(url)
    except sc.SoundCloudError as exc:
        if "not found" in str(exc) or "not a SoundCloud playlist" in str(exc):
            raise ApiError(404, "SoundCloud playlist not found, or it is private") from exc
        raise ApiError(502, "SoundCloud is unavailable, try again later") from exc
    if not tracks:
        raise ApiError(404, "none of the playlist's tracks can be played here")
    report = s.YoutubeImportReport(kept=len(tracks), missing=len(missing), missing_titles=missing)
    playlist = await run_db(_create, session, user_id, title or "SoundCloud playlist", tracks)
    return s.YoutubeImport(**playlist.model_dump(), report=report)


# ---------------------------------------------------------------- Spotify


@router.post("/spotify", response_model=s.SpotifyImportPreview)
async def import_spotify(user: CurrentUser, file: UploadFile = File(...)) -> s.SpotifyImportPreview:
    raw = await file.read(MAX_CSV + 1)
    if len(raw) > MAX_CSV:
        raise ApiError(413, "CSV must be 5 MB or smaller")
    rows = sm.parse_exportify(raw)
    if not rows:
        raise ApiError(400, "no tracks found: expected an Exportify CSV with a 'Track Name' column")
    if len(rows) > MAX_ROWS:
        raise ApiError(400, f"too many rows (max {MAX_ROWS})")
    gate = asyncio.Semaphore(CONCURRENCY)

    async def match(i: int, row: sm.CsvRow) -> s.SpotifyMatch:
        query = s.SpotifyQuery(title=row.title, artist=row.artist, album=row.album, duration=row.duration, local=row.local)
        async with gate:
            found = await match_row(row)
        return s.SpotifyMatch(
            row=i, query=query, match=found.match, alternatives=found.alternatives,
            confidence=found.confidence, needs_review=found.match is None or found.confidence < (sm.LOCAL_REVIEW_THRESHOLD if row.local else sm.REVIEW_THRESHOLD),
        )

    matches = await asyncio.gather(*(match(i, r) for i, r in enumerate(rows)))
    name = PurePath(file.filename or "Spotify import").stem or "Spotify import"
    return s.SpotifyImportPreview(name=name, matches=list(matches))


@router.post("/apple", response_model=s.SpotifyImportPreview)
async def import_apple(user: CurrentUser, file: UploadFile = File(...)) -> s.SpotifyImportPreview:
    """A Music app playlist export (.txt or .xml): the same match preview as `/spotify`; commit the
    reviewed tracks with `/spotify/commit`."""
    raw = await file.read(MAX_CSV + 1)
    if len(raw) > MAX_CSV:
        raise ApiError(413, "file must be 5 MB or smaller")
    listed, rows = xi.parse_apple_playlist(raw)
    if not rows:
        raise ApiError(400, "no songs found: export the playlist from the Music app "
                            "(File > Library > Export Playlist) as a text or XML file")
    if len(rows) > MAX_ROWS:
        raise ApiError(400, f"too many rows (max {MAX_ROWS})")
    gate = asyncio.Semaphore(CONCURRENCY)

    async def match(i: int, row: sm.CsvRow) -> s.SpotifyMatch:
        query = s.SpotifyQuery(title=row.title, artist=row.artist, album=row.album, duration=row.duration)
        async with gate:
            found = await match_row(row)
        return s.SpotifyMatch(
            row=i, query=query, match=found.match, alternatives=found.alternatives,
            confidence=found.confidence, needs_review=found.match is None or found.confidence < sm.REVIEW_THRESHOLD,
        )

    matches = await asyncio.gather(*(match(i, r) for i, r in enumerate(rows)))
    name = listed or PurePath(file.filename or "Apple Music import").stem or "Apple Music import"
    return s.SpotifyImportPreview(name=name[:200], matches=list(matches))


@router.post("/spotify/commit", response_model=s.Playlist)
def commit_spotify(body: CommitBody, user: CurrentUser, session: DbSession) -> s.Playlist:
    return _create(session, user.id, body.name, body.tracks)


# ---------------------------------------------------------------- Spotify listening history


@router.post("/spotify-history", response_model=s.SpotifyHistoryImport)
async def import_spotify_history(user: CurrentUser, files: list[UploadFile] = File(...)) -> s.SpotifyHistoryImport:
    """Spotify privacy-data history (JSON files or the export zip) into play history. No matching."""
    if sum(f.size or 0 for f in files) > sh.MAX_UPLOAD:
        raise ApiError(413, f"upload must be {sh.MAX_UPLOAD // (1024 * 1024)} MB or smaller")
    report = await run_db(sh.import_files, user.id, [(f.filename or "upload", f.file) for f in files])
    if report.plays_imported:
        sh.schedule_credits()
        spotify_enrich.schedule_enrich()
    return report


@router.delete("/spotify-history")
async def undo_spotify_history(user: CurrentUser) -> dict[str, int]:
    return {"removed": await run_db(sh.undo, user.id)}


# ---------------------------------------------------------------- YouTube / Apple Music listening history


def _uploads(files: list[UploadFile]) -> list[tuple[str, object]]:
    if sum(f.size or 0 for f in files) > sh.MAX_UPLOAD:
        raise ApiError(413, f"upload must be {sh.MAX_UPLOAD // (1024 * 1024)} MB or smaller")
    return [(f.filename or "upload", f.file) for f in files]


@router.post("/youtube-history", response_model=s.SpotifyHistoryImport)
async def import_youtube_history(user: CurrentUser, files: list[UploadFile] = File(...)) -> s.SpotifyHistoryImport:
    """Google Takeout `watch-history.json` (or the Takeout zip): YouTube Music plays into play history.
    Plays keep their video id; nothing is searched."""
    return await run_db(xi.import_watch_history, user.id, _uploads(files))


@router.delete("/youtube-history")
async def undo_youtube_history(user: CurrentUser) -> dict[str, int]:
    return {"removed": await run_db(sh.undo, user.id, (xi.YOUTUBE_MARKER,))}


@router.post("/apple-history", response_model=s.SpotifyHistoryImport)
async def import_apple_history(user: CurrentUser, files: list[UploadFile] = File(...)) -> s.SpotifyHistoryImport:
    """Apple privacy export `Apple Music Play Activity.csv` (or the zip holding it) into play history."""
    report = await run_db(xi.import_apple_history, user.id, _uploads(files))
    if report.plays_imported:
        sh.schedule_credits()
        spotify_enrich.schedule_enrich()
    return report


@router.delete("/apple-history")
async def undo_apple_history(user: CurrentUser) -> dict[str, int]:
    return {"removed": await run_db(sh.undo, user.id, (xi.APPLE_MARKER,))}


RESOLVE_PREFIXES = ("spotify:", "itunes:")


def _row_from_catalog(meta: dict) -> sm.CsvRow:  # noqa: ANN001 - a catalog_merge track row
    # Exportify-style credits: a bare "," separates artists ("Tyler, The Creator" stays one name).
    artist = ",".join(a.strip() for a in meta["artist"].split(", ") if a.strip())
    return sm.CsvRow(meta["title"], artist, meta.get("album") or None, meta.get("duration") or None, meta.get("isrc"))


def _imported_track(track_id: str) -> s.Track | None:
    """The stored track with its override applied: a corrected title/artist is what gets searched."""
    with Session(get_engine()) as session:
        return load_tracks(session, [track_id]).get(track_id)


async def resolve_source(track_id: str) -> sm.CsvRow | None:
    """What a resolve-on-play id stands for: title, artist, album, duration and ISRC when known.

    `itunes:<id>`: Apple catalog track. `spotify:<id>`: a catalog track an album page listed (its
    ISRC is fetched now, once, cached 30 days), else an imported history track (title and artist
    only, as imported), else a Spotify lookup. `spotify:h:<hash>`: imported only."""
    if (apple_id := itunes.parse_id(track_id)) is not None:
        try:
            meta = await itunes.track(apple_id)
        except itunes.ItunesError as exc:
            raise ApiError(502, "Apple catalog unavailable") from exc
        return _row_from_catalog(meta) if meta else None
    if not track_id.startswith("spotify:"):
        return None
    sp_id = spc.parse_id(track_id)
    listed = await spc.cached_track(sp_id) if sp_id else None
    if not listed:
        track = await run_db(_imported_track, track_id)
        if track is not None and track.source == "spotify":
            return sm.CsvRow(track.title, track.artist, track.album, None)
        if not sp_id:
            return None
    try:
        meta = await spc.track(sp_id)
    except spc.SpotifyError as exc:
        if not listed:
            if isinstance(exc, spc.SpotifyPaused):
                raise ApiError(503, "Spotify is temporarily unavailable, try later", "spotify_paused") from exc
            raise ApiError(502, "Spotify catalog unavailable") from exc
        meta = listed  # no ISRC this time; title, artist and length still match
    return _row_from_catalog(meta or listed) if (meta or listed) else None


async def resolve_track(track_id: str) -> s.Track:
    """A playable Track for a resolve-on-play id, via the cached import matcher (30 days). Matches
    are scored on title, artist and length (versions and junk penalized); the ISRC search runs first
    when the catalog gave one. Among the acceptable candidates the cleanest upload wins."""
    row = await resolve_source(track_id)
    if row is None:
        raise ApiError(404, "unknown track")
    token = parallel_cascade.set(True)  # someone is waiting to hear it: search in parallel
    try:
        result = await match_row(row)
    finally:
        parallel_cascade.reset(token)
    best = pick_match(row, result)
    if best is None:
        raise ApiError(404, "no playable match found")
    return best


def pick_match(row: sm.CsvRow, result: MatchResult) -> s.Track | None:
    """The playable match the resolve path accepts for `row`, or None (not confident enough)."""
    if result.match is None or result.confidence < sm.REVIEW_THRESHOLD:
        return None
    cands = [t for t in [result.match, *result.alternatives] if not t.video_id.startswith(RESOLVE_PREFIXES)]
    return cm.pick_playable(row, cands, sm.REVIEW_THRESHOLD)


def _fill_art(track_id: str, art: str) -> list[str]:
    with Session(get_engine()) as session:
        return fill_missing_artwork(session, [track_id], art)


# A tap resolves the match, then the client asks for its stream: start that stream resolve now.
PREPARE_ON_RESOLVE = True  # tests turn this off (it would reach YouTube)
_warming: set[asyncio.Task] = set()


def _warm_stream(video_id: str) -> None:
    if not PREPARE_ON_RESOLVE:
        return
    task = asyncio.ensure_future(stream.get_stream_info(video_id))
    _warming.add(task)
    task.add_done_callback(_warming.discard)
    task.add_done_callback(lambda t: t.cancelled() or t.exception())  # the play request retries on its own


async def _resolve_and_warm(track_id: str) -> s.Track:
    best = await resolve_track(track_id)
    _warm_stream(best.video_id)
    if best.artwork_url:  # a stored row without artwork takes the match's (fill-only)
        try:
            await run_db(_fill_art, track_id, best.artwork_url)
        except Exception as exc:  # noqa: BLE001 - playback must not fail over artwork
            log.warning("artwork fill for %s failed: %s", track_id, exc)
    return await apply_overrides(best)


@resolve_router.get("/resolve/{track_id}", response_model=s.Track)
async def resolve_any(track_id: str) -> s.Track:
    """`spotify:` (imported or catalog) and `itunes:` tracks: the playable match, or 404."""
    return await _resolve_and_warm(track_id)


@resolve_router.get("/spotify-track/{track_id}/resolve", response_model=s.Track)
async def resolve_spotify_track(track_id: str) -> s.Track:
    """Older clients' path for `spotify:` tracks (same as /api/resolve/{id})."""
    if not track_id.startswith("spotify:"):
        raise ApiError(404, "unknown Spotify track")
    return await _resolve_and_warm(track_id)
