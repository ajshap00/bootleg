"""Keeps yt-dlp current by itself.

YouTube changes something every few weeks and an old yt-dlp then gets HTTP 403 or fails to
extract, so every stream fails until someone updates it. Two triggers run the same update
(`youtube_service.update_ytdlp`, a `pip install -U` in this interpreter):

- a schedule: `settings.ytdlp_update_delay` seconds after startup, then every 24 hours;
- a failure: a stream resolve or upstream fetch that fails the way a stale yt-dlp does
  (`request_update`), at most once per `TRIGGER_COOLDOWN`, in the background.

One lock keeps the two from running at once. After an update that changed the version, the
resolved stream URLs are forgotten so the next play resolves with the new code.
Off with BOOTLEG_YTDLP_AUTO_UPDATE=0 (tests set it).
"""
from __future__ import annotations

import asyncio
import logging
import time

from . import youtube_service
from .config import settings

# Under uvicorn's logger: `bootleg.*` INFO lines are not printed (no logging config), and the
# before -> after line is the one record of what the server changed by itself.
log = logging.getLogger("uvicorn.error.ytdlp")

INTERVAL = 24 * 3600.0  # seconds between scheduled checks
TRIGGER_COOLDOWN = 3600.0  # a failure starts an update at most this often (scheduled runs count)

_lock = asyncio.Lock()
_last_attempt: float | None = None  # time.monotonic() of the last update started, any trigger
_trigger_task: asyncio.Task[None] | None = None


def should_trigger(now: float, last_attempt: float | None, busy: bool, enabled: bool = True,
                   cooldown: float = TRIGGER_COOLDOWN) -> bool:
    """Whether a failure should start an update now: enabled, none running, none within `cooldown`."""
    if not enabled or busy:
        return False
    return last_attempt is None or now - last_attempt >= cooldown


async def _forget_stream_urls() -> None:
    from . import stream  # stream imports this module

    await stream.forget_resolved()


async def run_update(reason: str) -> dict | None:
    """Run one update under the shared lock; None when another one is already running."""
    global _last_attempt
    if _lock.locked():
        return None
    async with _lock:
        _last_attempt = time.monotonic()
        try:
            result = await youtube_service.update_ytdlp()
        except Exception:  # noqa: BLE001 - a failed update must never take the server down
            log.exception("yt-dlp update (%s) failed", reason)
            return None
        if result["ok"]:
            log.info("yt-dlp update (%s): %s -> %s", reason, result["before"], result["after"])
        else:
            log.warning("yt-dlp update (%s) failed: %s -> %s: %s", reason, result["before"], result["after"],
                        (result["output"].strip().splitlines() or [""])[-1])
        if result.get("changed"):
            try:
                await _forget_stream_urls()
            except Exception:  # noqa: BLE001
                log.exception("could not clear stream URLs after the yt-dlp update")
        return result


def request_update(reason: str) -> bool:
    """A failure that looks like a stale yt-dlp: start an update in the background if allowed.

    Never blocks the caller. Returns whether an update was started."""
    global _trigger_task, _last_attempt
    if not should_trigger(time.monotonic(), _last_attempt, _lock.locked(), settings.ytdlp_auto_update):
        return False
    _last_attempt = time.monotonic()  # throttle at once: concurrent failures start one update
    _trigger_task = asyncio.get_running_loop().create_task(run_update(reason))
    return True


def cancel() -> None:
    """Shutdown: stop waiting on a failure-triggered update (pip itself runs on to completion)."""
    if _trigger_task is not None:
        _trigger_task.cancel()


async def run_forever() -> None:
    """The schedule: first check shortly after startup (never slows it), then daily."""
    if not settings.ytdlp_auto_update:
        return
    await asyncio.sleep(settings.ytdlp_update_delay)
    while True:
        await run_update("scheduled")
        await asyncio.sleep(INTERVAL)
