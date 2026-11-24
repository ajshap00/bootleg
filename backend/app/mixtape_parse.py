"""Pure parsing of tracklists (description timestamps, chapters) into mixtape entries."""
from __future__ import annotations

import re
from collections.abc import Iterable

from .schemas import Label, MixtapeEntry, Source, Track, proxy_url
from .titles import clean_title, detect_labels

_TS = r"(?:\d{1,2}:\d{2}:\d{2}|\d{1,3}:\d{2})"
_TS_RE = re.compile(rf"(?<![\d:]){_TS}(?![\d:])")
_LEAD_WRAP = re.compile(rf"^[\s\[\(\{{<]*({_TS})[\s\]\)\}}>]*")
_TRAIL_WRAP = re.compile(rf"[\s\[\(\{{<]*({_TS})[\s\]\)\}}>]*$")
_LEAD_NUMBER = re.compile(r"^\s*(?:#?\d{1,3}\s*[.)\]:]|[-*•·▶►>]+)\s+")
_SEPARATORS = " \t-–—:|.)]>~•·"


def to_seconds(ts: str) -> int:
    parts = [int(p) for p in ts.split(":")]
    secs = 0
    for p in parts:
        secs = secs * 60 + p
    return secs


def _clean_entry_title(raw: str) -> str:
    text = _LEAD_NUMBER.sub("", raw.strip())
    return text.lstrip(_SEPARATORS + "[({<").rstrip(" \t-–—:|~•·")


def _split_entry(raw_title: str, start: float) -> MixtapeEntry | None:
    cleaned = _clean_entry_title(raw_title)
    if not cleaned:
        return None
    title, artist = clean_title(cleaned, None)
    return MixtapeEntry(title=title or cleaned, artist=artist or None, start=start)


def _parse_line(line: str) -> tuple[int, str] | None:
    line = line.strip()
    if not line or "://" in line or "www." in line or not _TS_RE.search(line):
        return None
    # "1. 0:00 Name" / "01 - 0:00 Name": drop a leading ordinal before the timestamp.
    probe = _LEAD_NUMBER.sub("", line) if _LEAD_WRAP.match(_LEAD_NUMBER.sub("", line)) else line
    m = _LEAD_WRAP.match(probe)
    if m:
        rest = probe[m.end():]
        # time ranges "0:00 - 3:45 Name"
        rng = re.match(rf"^\s*[-–—~]\s*({_TS})(?![\d:])", rest)
        if rng:
            rest = rest[rng.end():]
        return to_seconds(m.group(1)), rest
    m = _TRAIL_WRAP.search(line)
    if m:
        return to_seconds(m.group(1)), line[: m.start()]
    return None


def parse_timestamps(description: str | None, duration: float | None = None) -> list[MixtapeEntry]:
    """Parse "0:00 Intro", "03:45 - Name", "1. Name 0:00", "[1:02:03] Name", "Name (4:10)".

    Returns [] when fewer than two usable entries are found or starts are not increasing.
    """
    if not description:
        return []
    entries: list[MixtapeEntry] = []
    for line in description.splitlines():
        parsed = _parse_line(line)
        if parsed is None:
            continue
        start, raw_title = parsed
        if duration and duration > 0 and start >= duration:
            continue
        entry = _split_entry(raw_title, float(start))
        if entry is not None:
            entries.append(entry)
    return validate_entries(entries)


def validate_entries(entries: list[MixtapeEntry]) -> list[MixtapeEntry]:
    if len(entries) < 2:
        return []
    # Whole seconds must increase too: segment track ids are `{videoId}@{int(start)}`.
    starts = [e.start for e in entries]
    if any(b <= a or int(b) <= int(a) for a, b in zip(starts, starts[1:])):
        return []
    return entries


def chapters_to_entries(chapters: Iterable[tuple[str, float]]) -> list[MixtapeEntry]:
    """Convert yt-dlp chapters (title, start) into cleaned entries."""
    out: list[MixtapeEntry] = []
    for title, start in chapters:
        entry = _split_entry(title or "", float(start))
        if entry is not None:
            out.append(entry)
    return validate_entries(out)


def entries_to_tracks(
    entries: list[MixtapeEntry],
    *,
    video_id: str,
    duration: float,
    default_artist: str,
    artwork_url: str | None,
    channel: str | None = None,
    source: Source = "youtube",
) -> list[Track]:
    """Expand entries into playable segment tracks (end = next start, last = duration)."""
    tracks: list[Track] = []
    for i, e in enumerate(entries):
        end = entries[i + 1].start if i + 1 < len(entries) else (duration if duration > e.start else e.start)
        start_int = int(e.start)
        labels: list[Label] = [lab for lab in detect_labels(e.title, channel, "", end - e.start, False)
                               if lab not in ("official", "mixtape")]
        tracks.append(
            Track(
                id=f"{video_id}@{start_int}",
                video_id=video_id,
                source=source,
                title=e.title,
                original_title=e.title,
                artist=e.artist or default_artist,
                duration=max(end - e.start, 0),
                artwork_url=proxy_url(artwork_url) if artwork_url else None,
                labels=labels,
                segment_start=e.start,
                segment_end=end,
                parent_video_id=video_id,
            )
        )
    return tracks


def normalize_entry(entry: MixtapeEntry) -> MixtapeEntry:
    """Clean a user-supplied entry. An explicit artist is kept and the title left intact."""
    title = entry.title.strip()
    if entry.artist and entry.artist.strip():
        return MixtapeEntry(title=title, artist=entry.artist.strip(), start=entry.start)
    cleaned, artist = clean_title(title, None)
    return MixtapeEntry(title=cleaned or title, artist=artist or None, start=entry.start)
