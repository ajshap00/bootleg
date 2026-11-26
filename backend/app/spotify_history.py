"""Import Spotify listening history (privacy data download) into play history and stats.

Two export formats, detected per row:
- Extended streaming history (`Streaming_History_Audio_*.json`, older `endsong_*.json`): `ts` (UTC end
  time), `ms_played`, `master_metadata_*`, `spotify_track_uri`. Stored with source "spotify_import".
- Account data (`StreamingHistory_music_*.json`, older `StreamingHistory<n>.json`): `endTime`
  ("YYYY-MM-DD HH:MM" UTC), `artistName`, `trackName`, `msPlayed`. Stored as "spotify_import_short".

Each distinct song becomes a lightweight `spotify:` Track (not playable; see `/api/spotify-track/{id}/resolve`).
The import itself searches nothing: artist credits come from the attribution cache now and from a
paced background job (`schedule_credits`) that keeps going until every imported artist is resolved.
Artwork and album ids come from the Spotify catalog in another background job (`spotify_enrich`).
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import math
import logging
import re
import threading
import zipfile
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import PurePosixPath
from typing import IO, Any

from sqlalchemy import bindparam, delete, func, insert, select, text, update
from sqlmodel import Session

from . import attribution
from . import schemas as s
from .db import get_engine, run_db
from .errors import ApiError
from .external_cache import write_cache
from .listens import EARLY_SKIP_SECONDS, EndReason, spotify_end_reason
from .models import HistoryRow, TrackRow, utcnow
from .tracks_repo import iso
from .unofficial_match import norm

log = logging.getLogger("bootleg.spotify_history")

MIN_MS = 30_000  # Spotify's own threshold for counting a stream
EARLY_SKIP_MS = int(EARLY_SKIP_SECONDS * 1000)
MAX_UPLOAD = 4 * 1024 * 1024 * 1024  # all uploaded files together (full exports carry video history too)
MAX_JSON = 1024 * 1024 * 1024  # history JSON read, uploads and zip entries together
# One history file, held in memory and parsed (json.loads needs several times its size). Spotify
# splits exports into files of roughly 10-15 MB, so this is far above any real file.
MAX_FILE = 150 * 1024 * 1024
MAX_TEXT = 1000  # a title, artist or album name is cut to this (Track's limit)
_import_lock = threading.Lock()  # one import at a time: each holds a parsed export in memory
MAX_ZIP_ENTRIES = 5000
EXTENDED, SHORT = "spotify_import", "spotify_import_short"
MARKERS = (EXTENDED, SHORT)
CHUNK = 10_000  # rows per transaction: never hold SQLite's write lock for long

# History files inside a privacy-data zip; video and podcast files are ignored.
_HISTORY_NAME = re.compile(
    r"^(?:Streaming_History_Audio_.*|endsong_\d+|StreamingHistory_music_\d+|StreamingHistory\d+)\.json$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Play:
    played_at: datetime  # aware, UTC
    track_id: str
    title: str
    artist: str
    album: str | None
    seconds: float | None  # None: unknown (YouTube watch history), counts as a stream
    marker: str
    end_reason: EndReason | None = None
    source: str = "spotify"  # the Track source of a new track row
    artwork_url: str | None = None  # a new track row's artwork (YouTube thumbnails)

    @property
    def stream(self) -> bool:
        """Spotify's own rule, 30 s. Imports never use the half-of-a-short-track rule: a song only
        ever skipped has its length estimated from those skips, which would make every skip a stream."""
        return self.seconds is None or self.seconds * 1000 >= MIN_MS


@dataclass
class Parsed:
    plays: list[Play]  # streams, and early skips (skipped with under 10 s heard)
    short: int = 0  # other plays under 30 s: dropped
    other: int = 0  # podcasts, videos, unreadable rows


# ---------------------------------------------------------------- reading uploads


def _too_big(name: str) -> ApiError:
    return ApiError(413, f"{name} is too large: each history file must be {MAX_FILE // (1024 * 1024)} MB or less")


def _read_capped(f: IO[bytes], budget: list[int], name: str) -> bytes:
    cap = min(budget[0], MAX_FILE)
    data = f.read(cap + 1)
    if len(data) > cap:
        if cap == MAX_FILE:
            raise _too_big(name)
        raise ApiError(413, f"history files must total {MAX_JSON // (1024 * 1024)} MB or less")
    budget[0] -= len(data)
    return data


def _zip_blobs(name: str, f: IO[bytes], budget: list[int], wanted: re.Pattern[str],
               nested: int) -> Iterator[tuple[str, bytes]]:
    """History files inside one zip; with `nested`, zips inside it are searched too (that many levels)."""
    try:
        zf = zipfile.ZipFile(f)
    except zipfile.BadZipFile as exc:
        raise ApiError(400, f"{name} is not a readable zip file") from exc
    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise ApiError(400, f"{name} has too many files")
        for info in infos:
            base = PurePosixPath(info.filename).name
            if info.is_dir():
                continue
            if nested and base.lower().endswith(".zip"):
                # Its bytes are not counted against `budget` (only what is read out of it is), so its
                # declared size is capped too.
                if info.file_size > MAX_JSON:
                    raise ApiError(413, f"{base} is too large")
                try:
                    with zf.open(info) as member:
                        yield from _zip_blobs(base, member, budget, wanted, nested - 1)
                except (zipfile.BadZipFile, RuntimeError, OSError, EOFError, NotImplementedError) as exc:
                    raise ApiError(400, f"{name}: cannot read {base} (damaged or encrypted zip)") from exc
                continue
            if not wanted.match(base):
                continue
            if info.file_size > MAX_FILE:
                raise _too_big(base)
            if info.file_size > budget[0]:
                raise ApiError(413, f"history files must total {MAX_JSON // (1024 * 1024)} MB or less")
            try:
                with zf.open(info) as member:
                    data = _read_capped(member, budget, base)
            except (zipfile.BadZipFile, RuntimeError, OSError, EOFError, NotImplementedError) as exc:
                raise ApiError(400, f"{name}: cannot read {base} (damaged or encrypted zip)") from exc
            yield base, data


def history_blobs(files: Iterable[tuple[str, IO[bytes]]], wanted: re.Pattern[str] = _HISTORY_NAME,
                  nested: int = 0) -> Iterator[tuple[str, bytes]]:
    """(name, bytes) for each uploaded file and each history file (`wanted` base names) inside an
    uploaded zip.

    Zips are read in memory with an entry cap and a byte budget on what is actually decompressed
    (declared sizes can lie), so a zip bomb stops at the budget.
    """
    budget = [MAX_JSON]
    for name, f in files:
        head = f.read(4)
        f.seek(0)
        if head.startswith(b"PK"):
            yield from _zip_blobs(name, f, budget, wanted, nested)
        else:
            yield name, _read_capped(f, budget, name)


# ---------------------------------------------------------------- parsing


def _key(text: str) -> str:
    """`norm`, or the casefolded text for names `norm` empties (non-Latin scripts, punctuation)."""
    return norm(text) or " ".join(text.casefold().split())


def _hash_id(artist: str, title: str) -> str:
    return "spotify:h:" + hashlib.sha1(f"{_key(artist)}|{_key(title)}".encode()).hexdigest()[:16]


def _track_id(uri: Any, artist: str, title: str) -> str:
    if isinstance(uri, str) and uri.startswith("spotify:track:") and re.fullmatch(r"[A-Za-z0-9]{8,40}", uri[14:]):
        return "spotify:" + uri[14:]
    return _hash_id(artist, title)  # local files and the Account-data format have no track URI


def _utc(value: str, fmt: str | None = None) -> datetime:
    dt = datetime.strptime(value, fmt) if fmt else datetime.fromisoformat(value.replace("Z", "+00:00"))
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def parse_rows(rows: Any, into: Parsed) -> None:
    """Add one history file's rows to `into`. Unknown rows count as `other`."""
    if not isinstance(rows, list):
        raise ApiError(400, "not a Spotify streaming history file (expected a JSON array)")
    for row in rows:
        try:
            if not isinstance(row, dict):
                raise ValueError
            if "ts" in row:  # Extended streaming history
                title, artist = row.get("master_metadata_track_name"), row.get("master_metadata_album_artist_name")
                ms, when, marker = row.get("ms_played"), _utc(row["ts"]), EXTENDED
                album, uri = row.get("master_metadata_album_album_name"), row.get("spotify_track_uri")
                reason = spotify_end_reason(row.get("reason_end"), row.get("skipped"))
            elif "endTime" in row:  # Account data
                title, artist = row.get("trackName"), row.get("artistName")
                ms, when, marker = row.get("msPlayed"), _utc(row["endTime"], "%Y-%m-%d %H:%M"), SHORT
                album, uri, reason = None, None, None
            else:
                raise ValueError
            if not isinstance(title, str) or not title.strip() or not isinstance(artist, str) or not artist.strip():
                into.other += 1  # podcast episode, audiobook, video
                continue
            if not isinstance(ms, (int, float)) or not math.isfinite(ms):  # stdlib json reads NaN/Infinity
                raise ValueError
            if ms < MIN_MS:
                # Only early skips are kept (skipped with under 10 s heard). Account data gives no
                # reason, so its short plays cannot be told apart and are dropped.
                if reason != "skipped" or ms >= EARLY_SKIP_MS:
                    into.short += 1
                    continue
            title, artist = title.strip()[:MAX_TEXT], artist.strip()[:MAX_TEXT]
            into.plays.append(Play(when, _track_id(uri, artist, title), title, artist,
                                   album.strip()[:MAX_TEXT] if isinstance(album, str) and album.strip() else None,
                                   round(ms / 1000, 3), marker, reason))
        except (KeyError, ValueError, TypeError, AttributeError):
            into.other += 1


def parse_blobs(blobs: Iterable[tuple[str, bytes]]) -> Parsed:
    parsed = Parsed([])
    for name, data in blobs:
        try:
            rows = json.loads(data)
        except (ValueError, UnicodeDecodeError) as exc:
            raise ApiError(400, f"{name} is not valid JSON") from exc
        parse_rows(rows, parsed)
    return parsed


# ---------------------------------------------------------------- storing


def estimate_duration(seconds: list[float]) -> float:
    """A song's length estimated from its plays.

    Spotify's `ms_played` overshoots the song when playback was paused or scrubbed, so the longest
    play is not the length. Plays that ran to the end pile up within a second of the true length:
    the longest whole-second value (counting its ±1 s neighbours) that several plays agree on wins.
    With nothing to agree on, fall back to the longest play.
    """
    counts = Counter(round(x) for x in seconds)
    support = {k: counts[k] + counts.get(k - 1, 0) + counts.get(k + 1, 0) for k in counts}
    top = max(support.values())
    if top < 2:
        return max(seconds)
    # Repeated partial plays (always skipping at the same spot) can also agree: of the well-supported
    # values, the longest is the full song.
    best = max(k for k, n in support.items() if n >= max(2, top / 4))
    near = [x for x in seconds if abs(x - best) <= 1.5]
    return max(near)


def _extended_span(session: Session, user_id: int) -> tuple[datetime, datetime] | None:
    lo, hi = session.execute(
        select(func.min(HistoryRow.played_at), func.max(HistoryRow.played_at))
        .where(HistoryRow.user_id == user_id, HistoryRow.source == EXTENDED)
    ).one()
    return (lo, hi) if lo is not None else None


def _count(session: Session, user_id: int, stream: bool, markers: tuple[str, ...] = MARKERS) -> int:
    """Imported streams (or, with stream False, imported skips) of the user."""
    return session.execute(
        select(func.count()).select_from(HistoryRow)
        .where(HistoryRow.user_id == user_id, HistoryRow.source.in_(markers),  # type: ignore[union-attr]
               func.coalesce(HistoryRow.stream, True) == stream)
    ).scalar_one()


def _stored_keys(session: Session, user_id: int, plays: list[Play]) -> set[tuple[str, datetime]]:
    """(track id, naive UTC time) of the user's stored plays in the span of `plays`."""
    if not plays:
        return set()
    times = [p.played_at for p in plays]
    rows = session.execute(
        select(HistoryRow.track_id, HistoryRow.played_at)
        .where(HistoryRow.user_id == user_id, HistoryRow.played_at >= min(times), HistoryRow.played_at <= max(times))  # type: ignore[operator]
    ).all()
    return {(tid, at.replace(tzinfo=None)) for tid, at in rows}


def _fill_reasons(session: Session, user_id: int, plays: list[Play]) -> int:
    """Set the end reason of stored imported plays that have none (imported by older versions)."""
    table = HistoryRow.__table__  # type: ignore[attr-defined]
    stmt = (
        update(table)
        .where(table.c.user_id == user_id, table.c.source.isnot(None), table.c.end_reason.is_(None),
               table.c.track_id == bindparam("b_track"), table.c.played_at == bindparam("b_at"))
        .values(end_reason=bindparam("b_reason"))
    )
    params = [{"b_track": p.track_id, "b_at": p.played_at, "b_reason": p.end_reason} for p in plays if p.end_reason]
    filled = 0
    for i in range(0, len(params), CHUNK):
        filled += session.execute(stmt, params[i:i + CHUNK]).rowcount or 0
    return filled


def store(user_id: int, parsed: Parsed, markers: tuple[str, ...] = MARKERS) -> s.SpotifyHistoryImport:
    """Insert tracks and plays (blocking; run through `run_db`). Idempotent per (user, track, time).

    Extended history is the complete record: Account-data plays inside its time span are dropped
    (and already-imported ones deleted), since the same play would otherwise count twice under a
    different track id. Plays of other sources (Apple Music, YouTube) are never dropped by it;
    `markers` are the sources this import's report counts.
    """
    plays = parsed.plays
    seen: set[tuple[str, datetime]] = set()
    unique: list[Play] = []
    for p in plays:
        if (p.track_id, p.played_at) not in seen:
            seen.add((p.track_id, p.played_at))
            unique.append(p)
    duplicates = len(plays) - len(unique)

    with Session(get_engine()) as session:
        span = _extended_span(session, user_id)
        ext = [p.played_at for p in unique if p.marker == EXTENDED]
        if ext:
            lo, hi = min(ext), max(ext)
            span = (min(lo, span[0]), max(hi, span[1])) if span else (lo, hi)
        if span:
            keep = [p for p in unique if p.marker != SHORT or not span[0] <= p.played_at <= span[1]]
            duplicates += len(unique) - len(keep)
            unique = keep

        # Tracks: one per song, length estimated from its plays; existing rows are kept
        # (they may already carry an artist credit).
        info: dict[str, Play] = {}
        lengths: dict[str, list[float]] = {}
        for p in unique:
            info.setdefault(p.track_id, p)
            lengths.setdefault(p.track_id, [])
            if p.stream and p.seconds is not None:  # a skip says nothing about the song's length
                lengths[p.track_id].append(p.seconds)
        skip_lengths: dict[str, float] = {}
        for p in unique:
            if not p.stream and p.seconds is not None:
                skip_lengths[p.track_id] = max(p.seconds, skip_lengths.get(p.track_id, 0.0))
        estimates = {tid: estimate_duration(v) if v else skip_lengths.get(tid, 0.0) for tid, v in lengths.items()}
        known = attribution.resolve_names([p.artist for p in info.values()])
        now = utcnow()
        track_rows = []
        for tid, p in info.items():
            match = known.get(norm(p.artist)) if len(norm(p.artist)) >= 2 else None  # "¥$" is not "S"
            track = s.Track(
                id=tid, video_id=tid, source=p.source, title=p.title, original_title=p.title, artist=p.artist,
                artist_id=match[1] if match else None, album=p.album, duration=estimates[tid], artwork_url=p.artwork_url,
            )
            track_rows.append({"id": tid, "data": track.model_dump_json(by_alias=True), "updated_at": now})
        for i in range(0, len(track_rows), CHUNK):
            session.execute(insert(TrackRow).prefix_with("OR IGNORE"), track_rows[i:i + CHUNK])
            session.commit()

        before = (_count(session, user_id, True, markers), _count(session, user_id, False, markers))
        rows = [
            {"user_id": user_id, "track_id": p.track_id, "played_at": p.played_at, "position": None,
             "source": p.marker, "seconds": p.seconds, "stream": p.stream, "end_reason": p.end_reason}
            for p in unique
        ]
        # One transaction: the Account-data plays the Extended ones replace are deleted first (an
        # Extended play can collide with one on the unique (user, track, time) index), and a
        # failed import rolls the delete back with the inserts, so no play is lost either way.
        deleted = [0, 0]  # streams, skips
        if ext:
            for i, is_stream in enumerate((True, False)):
                deleted[i] = session.execute(delete(HistoryRow).where(
                    HistoryRow.user_id == user_id, HistoryRow.source == SHORT,
                    HistoryRow.played_at >= span[0], HistoryRow.played_at <= span[1],  # type: ignore[index]
                    func.coalesce(HistoryRow.stream, True) == is_stream,
                )).rowcount
        # The streams this import adds, for the songs / artists it reports (a re-upload adds none).
        stored = _stored_keys(session, user_id, unique)
        new = [p for p in unique if p.stream and (p.track_id, p.played_at.replace(tzinfo=None)) not in stored]
        for i in range(0, len(rows), CHUNK):
            session.execute(insert(HistoryRow).prefix_with("OR IGNORE"), rows[i:i + CHUNK])
        imported = _count(session, user_id, True, markers) - before[0] + deleted[0]
        skips_added = _count(session, user_id, False, markers) - before[1] + deleted[1]
        # Plays imported before end reasons were kept get theirs from the re-upload.
        _fill_reasons(session, user_id, unique)
        session.commit()
    duplicates += len(unique) - imported - skips_added

    times = [p.played_at for p in plays]
    return s.SpotifyHistoryImport(
        plays_imported=imported, plays_skipped_short=parsed.short, skips_added=skips_added, skipped_other=parsed.other,
        duplicates=duplicates, tracks=len({p.track_id for p in new}),
        artists=len({_key(p.artist) for p in new}),
        range=s.ImportRange(**{"from": iso(min(times)) if times else None, "to": iso(max(times)) if times else None}),
    )


def import_files(user_id: int, files: list[tuple[str, IO[bytes]]]) -> s.SpotifyHistoryImport:
    if not _import_lock.acquire(blocking=False):
        raise ApiError(409, "another Spotify history import is running: try again when it has finished")
    try:
        parsed = parse_blobs(history_blobs(files))
        if not parsed.plays and not parsed.short:
            raise ApiError(400, "no Spotify streaming history found: upload the Streaming_History_Audio_*.json "
                                "or StreamingHistory_music_*.json files, or the export's zip")
        return store(user_id, parsed)
    finally:
        _import_lock.release()


def undo(user_id: int, markers: tuple[str, ...] = MARKERS) -> int:
    with Session(get_engine()) as session:
        result = session.execute(
            delete(HistoryRow).where(HistoryRow.user_id == user_id, HistoryRow.source.in_(markers))  # type: ignore[union-attr]
        )
        session.commit()
        return result.rowcount or 0


# ---------------------------------------------------------------- background artist credits
#
# One distinct artist name is looked up once (YT Music artist search, exact normalized name) and the
# answer lands on every Spotify track by that name in one UPDATE. Progress lives in the database
# (tracks without an artistId plus the `attr:artist:` cache rows), so a restart resumes where the
# last run stopped. A miss stores when to try again, so an unknown name is never hammered.
#
# A name the artist search misses gets a second, conservative try: a YT Music song search for one
# of its most played titles. A song whose title matches credits its artist when the name is the
# same up to a leading "The" / "Ms." / "Mr.", or is the first name of a joint credit ("A, B",
# "A & B"), or is a shorter form of the name that the artist search also listed ("Pharrell" for
# "Pharrell Williams"). A wrong credit merges stats under the wrong artist, so anything looser
# stays a miss.

LOOKUP_DELAY = 90.0  # after startup, behind the upload backfill
LOOKUP_PAUSE = 1.5  # between YT Music lookups: one search every ~2 s at most
LOOKUP_SECONDS = 10.0  # one YT Music artist search
MAX_ERRORS = 3  # lookups failing in a row end a pass; the runner backs off and tries again
ERROR_BACKOFF = 60.0  # first wait after a failed pass; doubles up to MAX_BACKOFF
MAX_BACKOFF = 30 * 60.0
EMPTY_RETRY = timedelta(hours=1)  # YT Music returned no artists at all: likely a hiccup
MISS_RETRY = (timedelta(days=1), timedelta(days=7), timedelta(days=30))  # by attempts so far
MISS_VERSION = 2  # misses cached before the song fallback (no "m") are looked up again at once
FALLBACK_TITLES = 3  # song searches per missed name; each retry takes the next most played titles
_task: asyncio.Task[int] | None = None
_wake: asyncio.Event | None = None
_THE_RE = re.compile(r"^the\s+", re.IGNORECASE)
_TITLE_RE = re.compile(r"^(?:the|ms|mrs|mr)\.?\s+", re.IGNORECASE)
_JOINT_RE = re.compile(r"\s*(?:,|&)\s+")
MIN_SHORT_KEY = 4  # a shorter form of the name ("Pharrell") must be at least this long
_FEAT_GROUP_RE = re.compile(r"\s*[(\[]\s*(?:feat|ft|featuring|with)\b[^)\]]*[)\]]", re.IGNORECASE)
_FEAT_TAIL_RE = re.compile(r"\s+(?:feat|ft|featuring)\b\.?.*$", re.IGNORECASE)


def _uncredited_artists() -> list[str]:
    """Artist names of Spotify tracks without an artistId, most played first."""
    with Session(get_engine()) as session:
        rows = session.execute(text(
            "SELECT json_extract(t.data, '$.artist') AS a, COUNT(h.id) AS n FROM tracks t "
            "LEFT JOIN history h ON h.track_id = t.id "
            "WHERE t.id LIKE 'spotify:%' AND json_extract(t.data, '$.artistId') IS NULL "
            "GROUP BY a ORDER BY n DESC"
        )).all()
    return [r[0] for r in rows if r[0]]


def _credit(artist: str, match: attribution.Match) -> int:
    """Store the confirmed artistId on every Spotify track by `artist` (stats then merge by id)."""
    with Session(get_engine()) as session:
        result = session.execute(text(
            "UPDATE tracks SET data = json_set(data, '$.artistId', :id) WHERE id LIKE 'spotify:%' "
            "AND json_extract(data, '$.artist') = :a AND json_extract(data, '$.artistId') IS NULL"
        ), {"a": artist, "id": match[1]})
        session.commit()
        return result.rowcount or 0


def _artist_key(name: str) -> str:
    """`_key`, except that a name `norm` cuts to one character keys on its casefolded text: "¥$" and
    "S" are different artists."""
    n = norm(name)
    return n if len(n) >= 2 else " ".join(name.casefold().split())


def _cache_key(name: str) -> str:
    return f"attr:artist:{_artist_key(name)}"


def _cache_rows(keys: list[str]) -> dict[str, tuple[dict[str, Any], datetime]]:
    """Raw `attr:artist:` rows (value, fetched_at UTC) for `keys`, expired ones included."""
    from .models import ExternalCache

    out: dict[str, tuple[dict[str, Any], datetime]] = {}
    with Session(get_engine()) as session:
        for i in range(0, len(keys), 500):
            rows = session.execute(select(ExternalCache).where(
                ExternalCache.key.in_(keys[i:i + 500]))).scalars().all()  # type: ignore[attr-defined]
            for row in rows:
                fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=timezone.utc)
                out[row.key] = (json.loads(row.value_json), fetched)
    return out


def _due(row: tuple[dict[str, Any], datetime] | None, now: datetime) -> datetime | attribution.Match | None:
    """What the cache says about one name: a Match to credit now, or when to look it up (`now` or later)."""
    if row is None or now - row[1] > attribution.TTL:
        return now
    value, fetched = row
    if v := value.get("v"):
        return (v["name"], v["id"])
    if value.get("m", 0) < MISS_VERSION:
        return now  # a miss from before the song fallback, or from the upload attribution
    retry = value.get("retry")
    if retry:
        return datetime.fromisoformat(retry)
    return fetched + MISS_RETRY[0]  # a miss cached by the upload attribution (no retry recorded)


def _pick(name: str, results: list[s.ArtistSummary]) -> s.ArtistSummary | None:
    """The result that is this artist: exact normalized name, else the same name with or without a
    leading "The" (Spotify "The Jackson 5", YT Music "Jackson 5"). Only names in this one result list
    count; a joint credit ("50 Cent, DJ Whoo Kid") is never split, since "Oh, My." is not "Oh"."""
    key, bare = _artist_key(name), _artist_key(_THE_RE.sub("", name))
    if not key:
        return None
    return (next((a for a in results if _artist_key(a.name) == key), None)
            or next((a for a in results if bare and _artist_key(_THE_RE.sub("", a.name)) == bare), None))


def _same_names(name: str) -> set[str]:
    """Keys of the forms of `name` a song's artist may carry: as is, without a leading "The" / "Ms." /
    "Mr.", and the first name of a joint credit."""
    forms = {name, _TITLE_RE.sub("", name)}
    first = _JOINT_RE.split(name, maxsplit=1)[0]
    if first != name:
        forms |= {first, _TITLE_RE.sub("", first)}
    return {k for k in map(_artist_key, forms) if k}


def _words(name: str) -> list[str]:
    return [w for w in (norm(x) for x in _TITLE_RE.sub("", name).split()) if w]


def _shorter_form(short: str, name: str) -> bool:
    """`short` is `name` with trailing words dropped ("Pharrell" for "Pharrell Williams")."""
    a, b = _words(short), _words(name)
    return 0 < len(a) < len(b) and b[:len(a)] == a and len("".join(a)) >= MIN_SHORT_KEY


def _title_key(title: str) -> str:
    """A title without its featured artists, wherever they sit: "Onna Come Up (feat. G Herbo) [Remix]"
    and "Onna Come Up [Remix] (feat. G Herbo)" are one title."""
    bare = _FEAT_TAIL_RE.sub("", _FEAT_GROUP_RE.sub("", title))
    return norm(bare) or _key(bare)


def _from_songs(name: str, title: str, songs: list[dict[str, Any]],
                listed: list[s.ArtistSummary]) -> attribution.Match | None:
    """The artist of a song result whose title matches `title` and whose artist is `name` (see
    `_same_names`), or a shorter form of it that the artist search for `name` also listed."""
    want = _title_key(title)
    same = _same_names(name)
    listed_ids = {a.browse_id for a in listed}
    for item in songs:
        if not want or _title_key(str(item.get("title") or "")) != want:
            continue
        for a in item.get("artists") or []:
            if not isinstance(a, dict) or not a.get("id") or not a.get("name"):
                continue
            if _artist_key(a["name"]) in same or (a["id"] in listed_ids and _shorter_form(a["name"], name)):
                return (a["name"], a["id"])
    return None


def _top_titles(name: str, limit: int, offset: int = 0) -> list[str]:
    """The most played titles of imported tracks credited to `name`, from `offset` (modulo their
    count) on."""
    with Session(get_engine()) as session:
        rows = session.execute(text(
            "SELECT json_extract(t.data, '$.title') AS title, COUNT(h.id) AS n FROM tracks t "
            "LEFT JOIN history h ON h.track_id = t.id "
            "WHERE t.id LIKE 'spotify:%' AND json_extract(t.data, '$.artist') = :a "
            "GROUP BY t.id ORDER BY n DESC, t.id"
        ), {"a": name}).all()
    titles = [r[0] for r in rows if r[0]]
    start = offset % len(titles) if titles else 0
    return titles[start:start + limit]


async def _search_songs(query: str) -> list[dict[str, Any]]:
    from . import youtube_service as yt

    return await yt.search_songs_raw(query)


async def _lookup(name: str, tries: int) -> attribution.Match | None:
    """A YT Music artist search, then (on a miss) song searches for the name's most played titles,
    paced and cached under the attribution key. Raises when YT Music fails (nothing cached then)."""
    results = await asyncio.wait_for(attribution._search_artists(name), LOOKUP_SECONDS)
    found = _pick(name, results)
    match: attribution.Match | None = (found.name, found.browse_id) if found else None
    if match is None:
        stripped = _TITLE_RE.sub("", name)
        if stripped != name and (alt := _pick(stripped, results)):
            match = (alt.name, alt.browse_id)  # "Ms. Lauryn Hill" is listed as "Lauryn Hill"
    if match is None:
        for title in await run_db(_top_titles, name, FALLBACK_TITLES, tries * FALLBACK_TITLES):
            await asyncio.sleep(LOOKUP_PAUSE)
            songs = await asyncio.wait_for(_search_songs(f"{title} {name}"), LOOKUP_SECONDS)
            if match := _from_songs(name, title, songs, results):
                break
    if match:
        value: dict[str, Any] = {"v": {"name": match[0], "id": match[1]}}
    else:  # no artists at all on the first try is likely a hiccup: retry soon, then back off
        wait = EMPTY_RETRY if not results and not tries else MISS_RETRY[min(tries, len(MISS_RETRY) - 1)]
        value = {"v": None, "retry": (datetime.now(timezone.utc) + wait).isoformat(), "tries": tries + 1,
                 "m": MISS_VERSION}
    await run_db(write_cache, _cache_key(name), value)
    return match


@dataclass
class Pass:
    credited: int = 0
    lookups: int = 0
    errors: int = 0  # lookups that raised (nothing cached for those names)
    failed: bool = False  # stopped on YT Music errors
    next_due: datetime | None = None  # earliest retry of a name still waiting


async def credit_pass(pause: float | None = None, max_lookups: int | None = None) -> Pass:
    """Credit every uncredited imported artist the cache already knows, then look up each name that
    is due (most played first), pausing between lookups. Never raises."""
    out = Pass()
    errors = 0

    def wait_for(when: datetime) -> None:
        out.next_due = min(out.next_due or when, when)

    try:
        # A name norm() cuts to one character or empties ("¥$", non-Latin scripts) keys on its
        # casefolded text instead (`_artist_key`).
        names = [n for n in await run_db(_uncredited_artists) if _artist_key(n)]
        rows = await run_db(_cache_rows, sorted({_cache_key(n) for n in names}))
        for name in names:
            key = _cache_key(name)
            now = datetime.now(timezone.utc)
            due = _due(rows.get(key), now)
            if isinstance(due, datetime):
                if due > now:
                    wait_for(due)
                    continue
                if max_lookups is not None and out.lookups >= max_lookups:
                    continue
                out.lookups += 1
                row = rows.get(key)
                try:
                    # Attempts made before the song fallback do not count toward its titles and waits.
                    old = row is None or row[0].get("m", 0) < MISS_VERSION
                    due = await _lookup(name, 0 if old else int(row[0].get("tries", 0)))
                    errors = 0
                    rows.update(await run_db(_cache_rows, [key]))  # names sharing the key reuse it
                except Exception as exc:  # noqa: BLE001 - YT Music down or throttling: back off
                    errors += 1
                    out.errors += 1
                    log.warning("artist lookup for %r failed: %s", name, str(exc)[:200] or type(exc).__name__)
                    if errors >= MAX_ERRORS:
                        out.failed = True
                        break
                    due = None
                else:
                    if due is None and isinstance(retry := _due(rows.get(key), now), datetime):
                        wait_for(retry)
                if out.lookups % 100 == 0:
                    log.info("spotify artist credits: %d lookups, %d tracks credited so far",
                             out.lookups, out.credited)
                await asyncio.sleep(LOOKUP_PAUSE if pause is None else pause)
            if due:
                out.credited += await run_db(_credit, name, due)
    except Exception as exc:  # noqa: BLE001 - best effort
        log.warning("spotify artist credits stopped: %s", exc)
        out.failed = True
    if out.credited:
        log.info("credited %d imported Spotify tracks to YT Music artists", out.credited)
    return out


async def credit_artists(delay: float = 0.0, pause: float | None = None, max_lookups: int | None = None) -> int:
    """One `credit_pass` after `delay`; returns the number of tracks credited."""
    await asyncio.sleep(delay)
    return (await credit_pass(pause, max_lookups)).credited


async def _run(delay: float, wake: asyncio.Event) -> int:
    """Passes until every imported artist is credited or waiting on a retry, then sleeps until the
    next retry is due (or `wake` is set by a new import). Backs off while YT Music fails."""
    total = 0
    backoff = ERROR_BACKOFF
    wait: float | None = delay
    while True:
        if wait is None:
            return total
        if wait > 0:
            try:
                await asyncio.wait_for(wake.wait(), wait)
            except asyncio.TimeoutError:
                pass
        wake.clear()
        result = await credit_pass()
        total += result.credited
        if result.failed or result.errors:  # a name that keeps failing is retried at most every 30 min
            wait, backoff = backoff, min(backoff * 2, MAX_BACKOFF)
            continue
        backoff = ERROR_BACKOFF
        if result.next_due is None:
            wait = 0.0 if wake.is_set() else None
        else:
            wait = max(0.0, (result.next_due - datetime.now(timezone.utc)).total_seconds())


def schedule_credits(delay: float = 0.0) -> None:
    """Single-flight: a runner already waiting is woken to pass again now."""
    global _task, _wake
    if _task is not None and not _task.done() and _task.get_loop() is asyncio.get_running_loop():
        if _wake is not None:
            _wake.set()
        return
    _wake = asyncio.Event()
    _task = asyncio.create_task(_run(delay, _wake))


def cancel_credits() -> None:
    if _task is not None:
        _task.cancel()
