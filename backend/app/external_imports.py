"""Parsers for playlist and listening-history exports from other services.

- Google Takeout (YouTube and YouTube Music): playlist CSVs (`playlists/*.csv`, video ids) and
  `watch-history.json` (YouTube Music plays only).
- Apple Music: a playlist exported from the Music app (File > Library > Export Playlist) as text
  (tab-separated, UTF-16 or UTF-8) or XML, and the privacy export's `Apple Music Play Activity.csv`.

History plays go through `spotify_history.store`, each source under its own marker so undo is
scoped to it. YouTube plays keep their video id (playable as is); Apple plays get the same
resolve-on-play hash ids as Spotify Account-data plays (`spotify:h:<hash>` of artist and title).
"""
from __future__ import annotations

import csv
import io
import json
import plistlib
import re
from collections.abc import Iterable
from pathlib import PurePath
from typing import Any
from urllib.parse import parse_qs, urlparse
from xml.parsers.expat import ExpatError

from . import schemas as s
from . import spotify_history as sh
from . import spotify_match as sm
from .errors import ApiError
from .listens import EndReason
from .titles import clean_channel, clean_title

YOUTUBE_MARKER = "youtube_import"
APPLE_MARKER = "apple_import"
WATCH_HISTORY_NAME = re.compile(r"^watch-history\.json$", re.IGNORECASE)
APPLE_ACTIVITY_NAME = re.compile(r"^Apple Music Play Activity\.csv$", re.IGNORECASE)
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_WATCHED = re.compile(r"^Watched\s+", re.IGNORECASE)
_APPLE_SKIPPED = {"TRACK_SKIPPED_FORWARDS", "TRACK_SKIPPED_BACKWARDS", "MANUALLY_SELECTED_PLAYBACK_OF_A_DIFF_ITEM"}


def decode_text(raw: bytes) -> str:
    """UTF-16 (with a BOM, or NUL bytes early on: the Music app's text export) or UTF-8."""
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")
    head = raw[:200]
    if head and head.count(b"\x00") * 4 >= len(head):
        return raw.decode("utf-16-le" if head[1:2] == b"\x00" else "utf-16-be", errors="replace")
    return raw.decode("utf-8-sig", errors="replace")


# ---------------------------------------------------------------- YouTube Takeout playlists


def takeout_playlist_name(filename: str | None) -> str:
    """The playlist's name from its file: "Road trip-videos.csv" -> "Road trip"."""
    stem = PurePath(filename or "").stem.strip()
    stem = re.sub(r"\s*-\s*videos$", "", stem, flags=re.IGNORECASE)
    return stem or "YouTube playlist"


def parse_takeout_playlist(raw: bytes) -> list[str] | None:
    """Video ids of a Takeout playlist CSV, in order. Older exports put a metadata block (playlist
    id, title, ...) before the video rows; the rows start after the header that has "Video ID".
    None when the file has no such column (the playlists index, another CSV)."""
    rows = list(csv.reader(io.StringIO(decode_text(raw), newline="")))
    for i, row in enumerate(rows):
        cells = [c.strip().lower() for c in row]
        if "video id" in cells:
            col = cells.index("video id")
            break
    else:
        return None
    return [r[col].strip() for r in rows[i + 1:] if len(r) > col and VIDEO_ID.fullmatch(r[col].strip())]


# ---------------------------------------------------------------- YouTube watch history


def _video_id(url: Any) -> str | None:
    if not isinstance(url, str):
        return None
    parsed = urlparse(url)
    vid = (parse_qs(parsed.query).get("v") or [None])[0]
    if vid is None and parsed.hostname and parsed.hostname.endswith("youtu.be"):
        vid = parsed.path.strip("/")
    return vid if vid and VIDEO_ID.fullmatch(vid) else None


def parse_watch_history(rows: Any, into: sh.Parsed) -> None:
    """Add YouTube Music plays from a Takeout `watch-history.json` to `into`. Plain YouTube views,
    ads and removed videos count as `other`."""
    if not isinstance(rows, list):
        raise ApiError(400, "not a YouTube watch-history.json file (expected a JSON array)")
    for row in rows:
        try:
            if not isinstance(row, dict) or row.get("header") != "YouTube Music" or row.get("details"):
                raise ValueError  # plain YouTube, or an ad ("details": "From Google Ads")
            vid = _video_id(row.get("titleUrl"))
            raw = _WATCHED.sub("", str(row.get("title") or "")).strip()
            subs = row.get("subtitles")
            channel = subs[0].get("name") if isinstance(subs, list) and subs and isinstance(subs[0], dict) else None
            if not vid or not raw or not isinstance(channel, str) or not channel.strip():
                raise ValueError  # removed video, private video
            when = sh._utc(row["time"])
            title, artist = clean_title(raw, channel)
            artist = artist or clean_channel(channel) or channel.strip()
            into.plays.append(sh.Play(
                when, vid, title[:sh.MAX_TEXT], artist[:sh.MAX_TEXT], None, None, YOUTUBE_MARKER,
                source="youtube", artwork_url=s.proxy_url(f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
            ))
        except (KeyError, ValueError, TypeError, AttributeError):
            into.other += 1


def parse_watch_blobs(blobs: Iterable[tuple[str, bytes]]) -> sh.Parsed:
    parsed = sh.Parsed([])
    for name, data in blobs:
        if data.lstrip()[:1] == b"<":
            raise ApiError(400, f"{name} is HTML: export your YouTube history in JSON format")
        try:
            rows = json.loads(data)
        except (ValueError, UnicodeDecodeError) as exc:
            raise ApiError(400, f"{name} is not valid JSON") from exc
        parse_watch_history(rows, parsed)
    return parsed


# ---------------------------------------------------------------- Apple Music playlists


def _seconds(value: str) -> float | None:
    """ "245" or "4:05" -> 245.0."""
    value = value.strip()
    try:
        if ":" in value:
            secs = 0.0
            for part in value.split(":"):
                secs = secs * 60 + float(part)
        else:
            secs = float(value)
    except ValueError:
        return None
    return secs if 0 < secs < 24 * 3600 else None


def _plist_rows(raw: bytes) -> tuple[str | None, list[sm.CsvRow]]:
    try:
        data = plistlib.loads(raw)
    except (plistlib.InvalidFileException, ExpatError, ValueError, TypeError) as exc:
        raise ApiError(400, "that XML file is not an Apple Music playlist export") from exc
    if not isinstance(data, dict) or not isinstance(data.get("Tracks"), dict):
        raise ApiError(400, "that XML file is not an Apple Music playlist export")
    tracks = {str(k): v for k, v in data["Tracks"].items() if isinstance(v, dict)}
    playlists = [p for p in data.get("Playlists") or [] if isinstance(p, dict) and p.get("Playlist Items")]
    chosen = playlists[0] if playlists else None
    ids = ([str(i.get("Track ID")) for i in chosen["Playlist Items"] if isinstance(i, dict)]
           if chosen else list(tracks))
    rows: list[sm.CsvRow] = []
    for tid in ids:
        t = tracks.get(tid)
        if not t or not str(t.get("Name") or "").strip():
            continue
        ms = t.get("Total Time")
        rows.append(sm.CsvRow(
            str(t["Name"]).strip(), str(t.get("Artist") or t.get("Album Artist") or "").strip(),
            str(t.get("Album") or "").strip() or None,
            ms / 1000 if isinstance(ms, (int, float)) and ms > 0 else None,
        ))
    name = str(chosen.get("Name") or "").strip() if chosen else ""
    return name or None, rows


def parse_apple_playlist(raw: bytes) -> tuple[str | None, list[sm.CsvRow]]:
    """(playlist name when the file names one, rows) of a Music app playlist export: XML (plist)
    or text (tab-separated, header row with Name / Artist / Album / Time in seconds)."""
    text = decode_text(raw)
    start = text.lstrip()[:200]
    if start.startswith("<?xml") or start.startswith("<plist") or "<!DOCTYPE plist" in start:
        return _plist_rows(raw)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter="\t")
    header = next(reader, None)
    if not header:
        return None, []
    cols: dict[str, int] = {}
    for i, h in enumerate(header):
        cols.setdefault(h.strip().lower(), i)
    if "name" not in cols:
        return None, []

    def cell(r: list[str], key: str) -> str:
        i = cols.get(key)
        return r[i].strip() if i is not None and i < len(r) else ""

    rows: list[sm.CsvRow] = []
    for r in reader:
        title = cell(r, "name")
        if not title:
            continue
        rows.append(sm.CsvRow(title, cell(r, "artist") or cell(r, "album artist"), cell(r, "album") or None,
                              _seconds(cell(r, "time"))))
    return None, rows


# ---------------------------------------------------------------- Apple Music play activity


def _apple_reason(value: str) -> EndReason | None:
    value = value.strip().upper()
    if value in _APPLE_SKIPPED:
        return "skipped"
    if value == "NATURAL_END_OF_TRACK":
        return "finished"
    return None


def parse_apple_activity(raw: bytes, into: sh.Parsed) -> None:
    """Add plays from `Apple Music Play Activity.csv` to `into`: song rows ending a play (Event Type
    PLAY_END, when the column exists), 30 s or longer, or early skips like Spotify history."""
    reader = csv.DictReader(io.StringIO(decode_text(raw), newline=""))
    fields = {(f or "").strip().lower() for f in reader.fieldnames or []}
    if "song name" not in fields:
        raise ApiError(400, "not an Apple Music Play Activity file (expected a 'Song Name' column)")
    for rec in reader:
        try:
            low = {(k or "").strip().lower(): (v or "").strip() for k, v in rec.items() if isinstance(v, str)}
            event = low.get("event type", "")
            if event and event.upper() != "PLAY_END":
                raise ValueError  # PLAY_START, LYRIC_DISPLAY, ...
            if low.get("media type", "").upper() == "VIDEO":
                raise ValueError
            title = low.get("song name", "")
            artist = low.get("artist name") or low.get("container artist name") or ""
            if not title or not artist:
                raise ValueError
            stamp = low.get("event start timestamp") or low.get("event end timestamp") or low.get("event timestamp")
            if not stamp:
                raise ValueError
            when = sh._utc(stamp)
            ms = float(low.get("play duration milliseconds", ""))
            if ms != ms or ms < 0 or ms == float("inf"):
                raise ValueError
            reason = _apple_reason(low.get("end reason type", ""))
            if ms < sh.MIN_MS and (reason != "skipped" or ms >= sh.EARLY_SKIP_MS):
                into.short += 1
                continue
            title, artist = title[:sh.MAX_TEXT], artist[:sh.MAX_TEXT]
            album = (low.get("album name") or low.get("container album name") or "")[:sh.MAX_TEXT] or None
            into.plays.append(sh.Play(when, sh._hash_id(artist, title), title, artist, album,
                                      round(ms / 1000, 3), APPLE_MARKER, reason))
        except (KeyError, ValueError, TypeError, AttributeError):
            into.other += 1


def parse_apple_blobs(blobs: Iterable[tuple[str, bytes]]) -> sh.Parsed:
    parsed = sh.Parsed([])
    for _name, data in blobs:
        parse_apple_activity(data, parsed)
    return parsed


# ---------------------------------------------------------------- history imports (blocking)


def _import(user_id: int, marker: str, parse: Any, empty: str) -> s.SpotifyHistoryImport:
    if not sh._import_lock.acquire(blocking=False):
        raise ApiError(409, "another history import is running: try again when it has finished")
    try:
        parsed = parse()
        if not parsed.plays and not parsed.short:
            raise ApiError(400, empty)
        return sh.store(user_id, parsed, (marker,))
    finally:
        sh._import_lock.release()


def import_watch_history(user_id: int, files: list[tuple[str, Any]]) -> s.SpotifyHistoryImport:
    return _import(
        user_id, YOUTUBE_MARKER,
        lambda: parse_watch_blobs(sh.history_blobs(files, WATCH_HISTORY_NAME, nested=1)),
        "no YouTube Music plays found: upload watch-history.json (JSON format) from Google Takeout, or the Takeout zip",
    )


def import_apple_history(user_id: int, files: list[tuple[str, Any]]) -> s.SpotifyHistoryImport:
    return _import(
        user_id, APPLE_MARKER,
        lambda: parse_apple_blobs(sh.history_blobs(files, APPLE_ACTIVITY_NAME, nested=2)),
        "no Apple Music plays found: upload 'Apple Music Play Activity.csv' from your Apple data export, or the zip",
    )
