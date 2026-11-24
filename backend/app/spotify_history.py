"""Import Spotify listening history (privacy data download) into play history and stats.

Two export formats, detected per row:
- Extended streaming history (`Streaming_History_Audio_*.json`, older `endsong_*.json`): `ts` (UTC end
  time), `ms_played`, `master_metadata_*`, `spotify_track_uri`. Stored with source "spotify_import".
- Account data (`StreamingHistory_music_*.json`, older `StreamingHistory<n>.json`): `endTime`
  ("YYYY-MM-DD HH:MM" UTC), `artistName`, `trackName`, `msPlayed`. Stored as "spotify_import_short".

Each distinct song becomes a lightweight `spotify:` Track (not playable; see `/api/spotify-track/{id}/resolve`).
Nothing here searches YouTube: artist credits come from the attribution cache now and from a paced
background lookup later.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import zipfile
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import IO, Any

from sqlalchemy import delete, func, insert, select, text
from sqlmodel import Session

from . import attribution
from . import schemas as s
from .db import get_engine, run_db
from .errors import ApiError
from .models import HistoryRow, TrackRow, utcnow
from .tracks_repo import iso
from .unofficial_match import norm

log = logging.getLogger("bootleg.spotify_history")

MIN_MS = 30_000  # Spotify's own threshold for counting a stream
MAX_UPLOAD = 4 * 1024 * 1024 * 1024  # all uploaded files together (full exports carry video history too)
MAX_JSON = 1024 * 1024 * 1024  # history JSON read, uploads and zip entries together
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
    seconds: float
    marker: str


@dataclass
class Parsed:
    plays: list[Play]
    short: int = 0  # under 30 s
    other: int = 0  # podcasts, videos, unreadable rows


# ---------------------------------------------------------------- reading uploads


def _read_capped(f: IO[bytes], budget: list[int]) -> bytes:
    data = f.read(budget[0] + 1)
    if len(data) > budget[0]:
        raise ApiError(413, f"history files must total {MAX_JSON // (1024 * 1024)} MB or less")
    budget[0] -= len(data)
    return data


def history_blobs(files: Iterable[tuple[str, IO[bytes]]]) -> Iterator[tuple[str, bytes]]:
    """(name, JSON bytes) for each uploaded JSON file and each history JSON inside an uploaded zip.

    Zips are read in memory with an entry cap and a byte budget on what is actually decompressed
    (declared sizes can lie), so a zip bomb stops at the budget.
    """
    budget = [MAX_JSON]
    for name, f in files:
        head = f.read(4)
        f.seek(0)
        if head.startswith(b"PK"):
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
                    if info.is_dir() or not _HISTORY_NAME.match(base):
                        continue
                    if info.file_size > budget[0]:
                        raise ApiError(413, f"history files must total {MAX_JSON // (1024 * 1024)} MB or less")
                    try:
                        with zf.open(info) as member:
                            data = _read_capped(member, budget)
                    except (zipfile.BadZipFile, RuntimeError, OSError, EOFError, NotImplementedError) as exc:
                        raise ApiError(400, f"{name}: cannot read {base} (damaged or encrypted zip)") from exc
                    yield base, data
        else:
            yield name, _read_capped(f, budget)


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
            elif "endTime" in row:  # Account data
                title, artist = row.get("trackName"), row.get("artistName")
                ms, when, marker = row.get("msPlayed"), _utc(row["endTime"], "%Y-%m-%d %H:%M"), SHORT
                album, uri = None, None
            else:
                raise ValueError
            if not isinstance(title, str) or not title.strip() or not isinstance(artist, str) or not artist.strip():
                into.other += 1  # podcast episode, audiobook, video
                continue
            if not isinstance(ms, (int, float)) or ms < MIN_MS:
                into.short += 1
                continue
            title, artist = title.strip(), artist.strip()
            into.plays.append(Play(when, _track_id(uri, artist, title), title, artist,
                                   album.strip() if isinstance(album, str) and album.strip() else None,
                                   round(ms / 1000, 3), marker))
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


def _count(session: Session, user_id: int) -> int:
    return session.execute(
        select(func.count()).select_from(HistoryRow)
        .where(HistoryRow.user_id == user_id, HistoryRow.source.in_(MARKERS))  # type: ignore[union-attr]
    ).scalar_one()


def store(user_id: int, parsed: Parsed) -> s.SpotifyHistoryImport:
    """Insert tracks and plays (blocking; run through `run_db`). Idempotent per (user, track, time).

    Extended history is the complete record: Account-data plays inside its time span are dropped
    (and already-imported ones deleted), since the same play would otherwise count twice under a
    different track id.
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
            session.execute(delete(HistoryRow).where(
                HistoryRow.user_id == user_id, HistoryRow.source == SHORT,
                HistoryRow.played_at >= span[0], HistoryRow.played_at <= span[1],
            ))
            session.commit()
        if span:
            keep = [p for p in unique if p.marker == EXTENDED or not span[0] <= p.played_at <= span[1]]
            duplicates += len(unique) - len(keep)
            unique = keep

        # Tracks: one per song, length estimated from its plays; existing rows are kept
        # (they may already carry an artist credit).
        info: dict[str, Play] = {}
        lengths: dict[str, list[float]] = {}
        for p in unique:
            info.setdefault(p.track_id, p)
            lengths.setdefault(p.track_id, []).append(p.seconds)
        estimates = {tid: estimate_duration(v) for tid, v in lengths.items()}
        known = attribution.resolve_names([p.artist for p in info.values()])
        now = utcnow()
        track_rows = []
        for tid, p in info.items():
            match = known.get(norm(p.artist))
            track = s.Track(
                id=tid, video_id=tid, source="spotify", title=p.title, original_title=p.title, artist=p.artist,
                artist_id=match[1] if match else None, album=p.album, duration=estimates[tid],
            )
            track_rows.append({"id": tid, "data": track.model_dump_json(by_alias=True), "updated_at": now})
        for i in range(0, len(track_rows), CHUNK):
            session.execute(insert(TrackRow).prefix_with("OR IGNORE"), track_rows[i:i + CHUNK])
            session.commit()

        before = _count(session, user_id)
        rows = [
            {"user_id": user_id, "track_id": p.track_id, "played_at": p.played_at, "position": None,
             "source": p.marker, "seconds": p.seconds}
            for p in unique
        ]
        for i in range(0, len(rows), CHUNK):
            session.execute(insert(HistoryRow).prefix_with("OR IGNORE"), rows[i:i + CHUNK])
            session.commit()
        imported = _count(session, user_id) - before
    duplicates += len(unique) - imported

    times = [p.played_at for p in plays]
    return s.SpotifyHistoryImport(
        plays_imported=imported, plays_skipped_short=parsed.short, skipped_other=parsed.other,
        duplicates=duplicates, tracks=len({p.track_id for p in plays}),
        artists=len({_key(p.artist) for p in plays}),
        range=s.ImportRange(**{"from": iso(min(times)) if times else None, "to": iso(max(times)) if times else None}),
    )


def import_files(user_id: int, files: list[tuple[str, IO[bytes]]]) -> s.SpotifyHistoryImport:
    parsed = parse_blobs(history_blobs(files))
    if not parsed.plays and not parsed.short:
        raise ApiError(400, "no Spotify streaming history found: upload the Streaming_History_Audio_*.json "
                            "or StreamingHistory_music_*.json files, or the export's zip")
    return store(user_id, parsed)


def undo(user_id: int) -> int:
    with Session(get_engine()) as session:
        result = session.execute(
            delete(HistoryRow).where(HistoryRow.user_id == user_id, HistoryRow.source.in_(MARKERS))  # type: ignore[union-attr]
        )
        session.commit()
        return result.rowcount or 0


# ---------------------------------------------------------------- background artist credits

LOOKUP_DELAY = 90.0  # after startup, behind the upload backfill
LOOKUP_PAUSE = 1.0  # between YT Music lookups
MAX_LOOKUPS = 300  # per run; cached answers are free
_task: asyncio.Task[int] | None = None
_again = False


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
        rows = session.execute(text(
            "SELECT id, data FROM tracks WHERE id LIKE 'spotify:%' AND json_extract(data, '$.artist') = :a "
            "AND json_extract(data, '$.artistId') IS NULL"
        ), {"a": artist}).all()
        for tid, data in rows:
            payload = json.loads(data)
            payload["artistId"] = match[1]
            session.execute(text("UPDATE tracks SET data = :d WHERE id = :i"), {"d": json.dumps(payload), "i": tid})
        session.commit()
        return len(rows)


async def credit_artists(delay: float = 0.0, pause: float = LOOKUP_PAUSE, max_lookups: int = MAX_LOOKUPS) -> int:
    """Confirm imported artists against YT Music (cached first, then paced lookups) and store
    their artistId on the Spotify tracks. Stops on the first YT Music error. Never raises."""
    await asyncio.sleep(delay)
    credited = lookups = 0
    try:
        names = await run_db(_uncredited_artists)
        cached = await run_db(attribution.resolve_names, names)
        for name in names:
            if len(norm(name)) < 2:  # the cache key would be shared by unrelated names
                continue
            match = cached.get(norm(name))
            if match is None:
                hit = await run_db(attribution._cached, f"attr:artist:{norm(name)}")
                if hit is attribution._MISSING:
                    if lookups >= max_lookups:
                        continue
                    lookups += 1
                    try:
                        hit = await attribution._confirm(name)
                    except Exception:  # noqa: BLE001 - YT Music down: try again next start/import
                        break
                    await asyncio.sleep(pause)
                match = hit
            if match:
                credited += await run_db(_credit, name, match)
    except Exception as exc:  # noqa: BLE001 - best effort
        log.warning("spotify artist credits stopped: %s", exc)
    if credited:
        log.info("credited %d imported Spotify tracks to YT Music artists", credited)
    return credited


def schedule_credits() -> None:
    """Single-flight: a run already in progress runs once more when it finishes."""
    global _task, _again
    if _task is not None and not _task.done():
        _again = True
        return

    async def loop() -> int:
        global _again
        total = await credit_artists()
        while _again:
            _again = False
            total += await credit_artists()
        return total

    _task = asyncio.create_task(loop())


def cancel_credits() -> None:
    if _task is not None:
        _task.cancel()
