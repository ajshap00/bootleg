"""LRC text -> timed lines. Shared by LRCLIB (app.lyrics) and the vendored providers."""
from __future__ import annotations

import re

from .. import schemas as s

_LRC_LINE = re.compile(r"^\s*((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)\s*(.*)$")
_LRC_TS = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")


def parse_lrc(text: str) -> list[s.LyricLine]:
    lines: list[s.LyricLine] = []
    for raw in text.splitlines():
        m = _LRC_LINE.match(raw)
        if not m:
            continue
        for mm, ss, frac in _LRC_TS.findall(m.group(1)):
            fraction = int(frac) / (10 ** len(frac)) if frac else 0.0
            lines.append(s.LyricLine(t=int(mm) * 60 + int(ss) + fraction, text=m.group(2).strip()))
    lines.sort(key=lambda l: l.t)
    return lines
