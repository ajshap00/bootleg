"""Pure scoring of a Spotify CSV row against YT Music candidates."""
from __future__ import annotations

import csv
import io
import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher

from . import schemas as s

REVIEW_THRESHOLD = 0.7
_PAREN = re.compile(r"[\(\[][^\)\]]*[\)\]]")
_FEAT = re.compile(r"\b(?:feat|ft|featuring)\b\.?.*$", re.IGNORECASE)
_NON_WORD = re.compile(r"[^\w\s]")


@dataclass(frozen=True)
class CsvRow:
    title: str
    artist: str
    album: str | None
    duration: float | None


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = _FEAT.sub("", _PAREN.sub(" ", text.lower()))
    return " ".join(_NON_WORD.sub(" ", text).split())


def score_match(row: CsvRow, track: s.Track) -> float:
    """0..1: title similarity (0.5), artist match (0.3), duration closeness (0.2)."""
    title_sim = SequenceMatcher(None, normalize(row.title), normalize(track.title)).ratio()
    row_artists = {normalize(a) for a in re.split(r"[;,&]", row.artist) if normalize(a)}
    track_artists = {normalize(a) for a in re.split(r"[;,&]", track.artist) if normalize(a)}
    if row_artists and track_artists:
        artist_score = 1.0 if row_artists & track_artists else max(
            SequenceMatcher(None, a, b).ratio() for a in row_artists for b in track_artists
        ) * 0.6
    else:
        artist_score = 0.0
    if row.duration and track.duration:
        delta = abs(row.duration - track.duration)
        duration_score = 1.0 if delta <= 3 else max(0.0, 1 - (delta - 3) / 17)
    else:
        duration_score = 0.5
    score = 0.5 * title_sim + 0.3 * artist_score + 0.2 * duration_score
    if row.duration and track.duration and abs(row.duration - track.duration) > 20:
        score *= 0.6  # heavy penalty: probably a different recording
    return round(min(max(score, 0.0), 1.0), 3)


def rank(row: CsvRow, candidates: list[s.Track]) -> list[tuple[s.Track, float]]:
    return sorted(((t, score_match(row, t)) for t in candidates), key=lambda p: p[1], reverse=True)


def parse_exportify(raw: bytes) -> list[CsvRow]:
    """Read an Exportify CSV (headers matched case-insensitively)."""
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig", errors="replace")))
    rows: list[CsvRow] = []
    for rec in reader:
        low = {(k or "").strip().lower(): (v or "").strip() for k, v in rec.items()}
        title = low.get("track name") or low.get("title") or low.get("name") or ""
        if not title:
            continue
        artist = low.get("artist name(s)") or low.get("artist name") or low.get("artists") or low.get("artist") or ""
        ms = low.get("duration (ms)") or low.get("duration_ms") or ""
        rows.append(
            CsvRow(
                title=title,
                artist=artist,
                album=low.get("album name") or low.get("album") or None,
                duration=int(ms) / 1000 if ms.isdigit() else None,
            )
        )
    return rows


def first_artist(artist: str) -> str:
    return re.split(r"[;,]", artist)[0].strip()
