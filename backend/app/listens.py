"""What counts as a stream, and how a play ended.

A play counts as a stream when it was listened to for at least 30 s, or for at least half of a
track shorter than a minute. Shorter plays are kept (they are skips: a song queued up and skipped at
once) but no play count, minute total or list ever counts them.

Each history row stores the verdict once, at write time, in `history.stream` (1 / 0). Rows written
before the column existed hold NULL and count as streams: live plays were only posted after 30 s,
and imports dropped plays under 30 s. Queries use `stream_cond()`.
"""
from __future__ import annotations

from typing import Literal

from sqlalchemy import ColumnElement, func
from sqlmodel import col

from .models import HistoryRow

STREAM_SECONDS = 30.0
# A play skipped with less than this heard is an early skip: the only signal that a song is unwanted.
EARLY_SKIP_SECONDS = 10.0
SHORT_TRACK = 60.0  # tracks shorter than this count once half of them was heard

EndReason = Literal["finished", "skipped", "stopped"]
END_REASONS: tuple[str, ...] = ("finished", "skipped", "stopped")


def is_stream(seconds: float, duration: float | None) -> bool:
    if seconds >= STREAM_SECONDS:
        return True
    return bool(duration) and 0 < duration < SHORT_TRACK and seconds >= duration / 2  # type: ignore[operator]


def early_skip_cond() -> ColumnElement[bool]:
    """History rows that are early skips."""
    return (col(HistoryRow.end_reason) == "skipped") & (func.coalesce(col(HistoryRow.seconds), STREAM_SECONDS) < EARLY_SKIP_SECONDS)


def stream_cond() -> ColumnElement[bool]:
    """History rows that count as streams (NULL: rows from before the verdict was stored)."""
    return func.coalesce(col(HistoryRow.stream), True) == True  # noqa: E712


# Spotify Extended streaming history `reason_end` values. Anything else (endplay, logout, remote,
# trackerror, unexpected-exit, unexpected-exit-while-paused, unknown) means playback stopped.
_SPOTIFY_FINISHED = {"trackdone"}
_SPOTIFY_SKIPPED = {"fwdbtn", "backbtn", "clickrow"}


def spotify_end_reason(reason_end: object, skipped: object) -> EndReason | None:
    """How a Spotify play ended, from its `reason_end` and `skipped` fields (None when unknown)."""
    if skipped is True or reason_end in _SPOTIFY_SKIPPED:
        return "skipped"
    if reason_end in _SPOTIFY_FINISHED:
        return "finished"
    if isinstance(reason_end, str) and reason_end:
        return "stopped"
    return None
