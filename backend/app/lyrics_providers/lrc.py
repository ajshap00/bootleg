"""LRC text -> timed lines. Shared by LRCLIB (app.lyrics) and the vendored providers."""
from __future__ import annotations

import re

from .. import schemas as s

_LRC_LINE = re.compile(r"^\s*((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)\s*(.*)$")
_LRC_TS = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_LRC_OFFSET = re.compile(r"^\s*\[offset:\s*([+-]?\d+)\s*\]", re.IGNORECASE)
# Enhanced LRC word stamps ("[00:12.00]<00:12.00> Hello <00:12.40> world"): kept out of the text.
# Word-level highlighting would need a `words` field on the LyricLine schema.
_WORD_TS = re.compile(r"<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>")


def parse_lrc(text: str) -> list[s.LyricLine]:
    """Timed lines, sorted. Honors the `[offset:±ms]` tag: per the LRC format a positive offset
    makes lyrics appear sooner, so it is subtracted from every timestamp."""
    timed: list[tuple[float, str]] = []
    offset = 0.0
    for raw in text.splitlines():
        if om := _LRC_OFFSET.match(raw):
            offset = int(om.group(1)) / 1000
            continue
        m = _LRC_LINE.match(raw)
        if not m:
            continue
        words = re.sub(r"\s+", " ", _WORD_TS.sub(" ", m.group(2))).strip()
        for mm, ss, frac in _LRC_TS.findall(m.group(1)):
            fraction = int(frac) / (10 ** len(frac)) if frac else 0.0
            timed.append((int(mm) * 60 + int(ss) + fraction, words))
    lines = [s.LyricLine(t=round(max(0.0, t - offset), 3), text=words) for t, words in timed]
    lines.sort(key=lambda l: l.t)
    return lines
