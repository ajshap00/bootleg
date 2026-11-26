"""Connect: per-user cross-device playback session, held in memory (single server process).

Pure state machine plus per-connection delivery flags; no FastAPI, no database. Every method
runs on the event loop (the router's handlers are `async def`), so no locking is needed.

Delivery model: a connection never queues state payloads. `state_dirty` / `devices_dirty`
flags are set and the stream serializes the latest snapshot when it wakes, so a slow client
can never back up memory. Commands go in a small per-connection deque and are never
coalesced (a lost `transferAway` would leave two devices playing).

Liveness of the active device comes from its PUT heartbeats, not from its stream: a locked
phone keeps playing with its event stream suspended.
"""
from __future__ import annotations

import asyncio
import contextlib
import signal
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

OFFLINE_SECONDS = 30.0  # active device with no PUT for this long goes inactive (state kept, paused)
# ... and this long once its event stream closed too (tab closed, app quit). Above the client's
# 5 s heartbeat, so a device still playing with its stream dropped keeps the session.
CLOSED_GRACE_SECONDS = 8.0
HEARTBEAT_SECONDS = 15.0  # SSE comment ping interval
FORGET_SECONDS = 600.0  # disconnected, inactive devices drop off the device list
MAX_CONNECTIONS = 10  # open event streams per user; the oldest is closed beyond this
MAX_QUEUE = 200
MAX_COMMANDS = 32  # per connection; a client this far behind is dead anyway
# A publisher's `at` (when it read `position`) is trusted only this far before arrival: it removes
# the upload delay, but a badly skewed clock must not shift positions.
MAX_PUBLISH_AGE_MS = 2000


class ConnectError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def now_ms() -> int:
    return int(time.time() * 1000)


@dataclass(eq=False)
class Connection:
    device_id: str
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    opened_at: float = field(default_factory=time.monotonic)
    state_dirty: bool = True
    devices_dirty: bool = True
    sent_queue_rev: int = -1
    commands: deque[dict] = field(default_factory=lambda: deque(maxlen=MAX_COMMANDS))
    closed: bool = False
    bye: str | None = None  # why the server ended this stream; None on shutdown (clients reconnect)

    def close(self, bye: str | None = None) -> None:
        self.closed, self.bye = True, bye
        self.wake.set()


@dataclass(eq=False)
class Watcher:
    """A read-only listener on a user's playback state (stream overlay)."""
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    closed: bool = False
    bye: str | None = None

    def close(self, bye: str | None = None) -> None:
        self.closed, self.bye = True, bye
        self.wake.set()


@dataclass
class Device:
    id: str
    name: str
    last_seen: int = field(default_factory=now_ms)  # epoch ms
    conn: Connection | None = None
    last_seq: int = 0


@dataclass
class Playback:
    track: dict | None = None
    queue: list[dict] = field(default_factory=list)
    queue_ids: list[str] = field(default_factory=list)  # the publisher's queue item ids, parallel to `queue`
    queue_rev: int = 0
    index: int = 0
    next_up_count: int = 0  # entries right after `index` that are the user's Next Up list
    upcoming_total: int | None = None  # tracks left to play on the publisher, beyond the window too
    context: dict | None = None
    position: float = 0.0
    playing: bool = False
    rate: float = 1.0
    shuffle: bool = False
    repeat: str = "off"
    updated_at: int = field(default_factory=now_ms)

    def position_now(self, at: int) -> float:
        if not self.playing:
            return self.position
        return self.position + max(0, at - self.updated_at) / 1000 * self.rate


@dataclass
class UserSession:
    devices: dict[str, Device] = field(default_factory=dict)
    active: str | None = None
    playback: Playback = field(default_factory=Playback)
    version: int = 0
    last_publish: float = 0.0  # monotonic time of the active device's last PUT (or takeover)
    timer: asyncio.TimerHandle | None = None
    # Read-only state listeners (stream overlay). Not devices: never listed, never transfer targets.
    watchers: list[Watcher] = field(default_factory=list)

    def connections(self) -> list[Connection]:
        return [d.conn for d in self.devices.values() if d.conn]


class ConnectHub:
    def __init__(self) -> None:
        self.users: dict[int, UserSession] = {}

    def session(self, user_id: int) -> UserSession:
        return self.users.setdefault(user_id, UserSession())

    # ---- snapshots -------------------------------------------------------------------

    def snapshot(self, user_id: int, include_queue: bool = True) -> dict[str, Any]:
        u = self.session(user_id)
        p, at = u.playback, now_ms()
        out: dict[str, Any] = {
            "version": u.version,
            "activeDeviceId": u.active,
            "track": p.track,
            "index": p.index,
            "queueRev": p.queue_rev,
            "nextUpCount": p.next_up_count,
            "upcomingTotal": p.upcoming_total,
            "context": p.context,
            "position": p.position,
            "playing": p.playing,
            "rate": p.rate,
            "shuffle": p.shuffle,
            "repeat": p.repeat,
            "updatedAt": p.updated_at,
            "serverTime": at,
        }
        if include_queue:
            out["queue"] = p.queue
            out["queueIds"] = p.queue_ids
        return out

    def devices_payload(self, user_id: int) -> dict[str, Any]:
        u = self.session(user_id)
        devices = [
            {"id": d.id, "name": d.name, "online": d.conn is not None, "isActive": d.id == u.active,
             "lastSeen": d.last_seen}
            for d in sorted(u.devices.values(), key=lambda d: -d.last_seen)
        ]
        return {"devices": devices, "activeDeviceId": u.active, "serverTime": now_ms()}

    # ---- fan-out ---------------------------------------------------------------------

    def _broadcast(self, u: UserSession, state: bool = False, devices: bool = False) -> None:
        for c in u.connections():
            c.state_dirty |= state
            c.devices_dirty |= devices
            c.wake.set()
        if state:
            for w in u.watchers:
                w.wake.set()

    # ---- read-only watchers (stream overlay) -------------------------------------------

    def watch(self, user_id: int, max_watchers: int) -> Watcher:
        """Register a state listener; the oldest beyond `max_watchers` is closed."""
        u = self.session(user_id)
        for old in u.watchers[: max(0, len(u.watchers) - (max_watchers - 1))]:
            old.close("evicted")
        u.watchers = [w for w in u.watchers if not w.closed]
        w = Watcher()
        u.watchers.append(w)
        return w

    def unwatch(self, user_id: int, w: Watcher) -> None:
        u = self.session(user_id)
        u.watchers = [x for x in u.watchers if x is not w]

    def close_watchers(self, user_id: int, bye: str) -> None:
        for w in self.session(user_id).watchers:
            w.close(bye)

    def _command(self, u: UserSession, device_id: str | None, cmd: dict) -> bool:
        dev = u.devices.get(device_id) if device_id else None
        if not dev or not dev.conn:
            return False
        dev.conn.commands.append({**cmd, "serverTime": now_ms()})
        dev.conn.wake.set()
        return True

    # ---- devices ---------------------------------------------------------------------

    def _device(self, u: UserSession, device_id: str, name: str | None = None) -> Device:
        dev = u.devices.get(device_id)
        if dev is None:
            dev = u.devices[device_id] = Device(device_id, name or "Unknown device")
        elif name:
            dev.name = name
        dev.last_seen = now_ms()
        return dev

    def connect(self, user_id: int, device_id: str, name: str) -> Connection:
        u = self.session(user_id)
        self.sweep(user_id)
        dev = self._device(u, device_id, name)
        if dev.conn:  # same device reconnecting (iOS visibilitychange): replace, not add
            dev.conn.close("replaced")
            dev.conn = None
        others = sorted(u.connections(), key=lambda c: c.opened_at)
        for old in others[: max(0, len(others) - (MAX_CONNECTIONS - 1))]:
            old.close("evicted")
            u.devices[old.device_id].conn = None
        dev.conn = Connection(device_id)
        self._broadcast(u, devices=True)
        return dev.conn

    def disconnect(self, user_id: int, conn: Connection) -> None:
        u = self.session(user_id)
        dev = u.devices.get(conn.device_id)
        if dev and dev.conn is conn:  # identity: a replacing stream must survive the old one's cleanup
            dev.conn = None
            dev.last_seen = now_ms()
            if u.active == dev.id:  # time out sooner than a silent device that is still connected
                self._arm(user_id, u, max(0.0, self._time_left(u)))
            self._broadcast(u, devices=True)

    # ---- liveness --------------------------------------------------------------------

    def _arm(self, user_id: int, u: UserSession, after: float = OFFLINE_SECONDS) -> None:
        if u.timer:
            u.timer.cancel()
        with contextlib.suppress(RuntimeError):
            u.timer = asyncio.get_running_loop().call_later(after + 0.05, self.sweep, user_id)

    def _time_left(self, u: UserSession) -> float:
        """Seconds until the active device times out: sooner once its event stream has closed."""
        dev = u.devices.get(u.active) if u.active else None
        limit = OFFLINE_SECONDS if dev and dev.conn else min(OFFLINE_SECONDS, CLOSED_GRACE_SECONDS)
        return limit - (time.monotonic() - u.last_publish)

    def sweep(self, user_id: int) -> None:
        """Time out a silent active device and forget long-gone ones. Cheap; called often."""
        u = self.session(user_id)
        changed = False
        if u.active and self._time_left(u) < 0:
            p, at = u.playback, now_ms()
            p.position, p.playing, p.updated_at = p.position_now(at), False, at
            u.active = None
            u.version += 1
            changed = True
        cutoff = now_ms() - FORGET_SECONDS * 1000
        for dev_id in [d.id for d in u.devices.values() if not d.conn and d.id != u.active and d.last_seen < cutoff]:
            del u.devices[dev_id]
            changed = True
        if changed:
            self._broadcast(u, state=True, devices=True)
        if u.active:  # not yet: check again when its window ends
            self._arm(user_id, u, self._time_left(u))

    # ---- operations ------------------------------------------------------------------

    def publish(self, user_id: int, device_id: str, seq: int, body: dict, claim: bool = False) -> bool:
        """Apply a state PUT. Returns False for a stale seq (ignored)."""
        u = self.session(user_id)
        self.sweep(user_id)
        dev = self._device(u, device_id)
        devices_changed = False
        if u.active != device_id:
            if u.active is not None and not claim:
                raise ConnectError(409, "not_active", "another device is playing; transfer first")
            if u.active is not None:
                self._command(u, u.active, {"action": "transferAway", "fromDeviceId": device_id})
            u.active, dev.last_seq, devices_changed = device_id, 0, True
        if seq <= dev.last_seq:
            return False
        dev.last_seq = seq
        p = u.playback
        if body.get("queue") is not None:
            p.queue = body["queue"][:MAX_QUEUE]
            p.queue_ids = (body.get("queueIds") or [])[:MAX_QUEUE]
            p.queue_rev += 1
        p.track = body.get("track")
        p.index = body.get("index", 0)
        p.next_up_count = body.get("nextUpCount", 0)
        p.upcoming_total = body.get("upcomingTotal")
        p.context = body.get("context")
        p.position = max(0.0, float(body.get("position", 0.0)))
        p.playing = bool(body.get("playing")) and p.track is not None
        p.rate = float(body.get("rate", 1.0))
        p.shuffle = bool(body.get("shuffle"))
        p.repeat = body.get("repeat", "off")
        arrived = now_ms()
        at = body.get("at")
        p.updated_at = at if isinstance(at, int) and arrived - MAX_PUBLISH_AGE_MS <= at <= arrived else arrived
        u.version += 1
        u.last_publish = time.monotonic()
        self._arm(user_id, u, self._time_left(u))
        self._broadcast(u, state=True, devices=devices_changed)
        return True

    def command(self, user_id: int, from_id: str, action: str, fields: dict[str, Any] | None = None) -> None:
        """Forward a remote command (transport or queue edit) to the active device, which applies it."""
        u = self.session(user_id)
        self.sweep(user_id)
        self._device(u, from_id)
        cmd: dict[str, Any] = {**(fields or {}), "action": action, "fromDeviceId": from_id}
        if not self._command(u, u.active, cmd):
            raise ConnectError(409, "no_active_device", "no device is playing right now")

    def transfer(self, user_id: int, from_id: str, to_id: str) -> dict[str, Any]:
        u = self.session(user_id)
        self.sweep(user_id)
        self._device(u, from_id)
        target = u.devices.get(to_id)
        if to_id != from_id and (target is None or target.conn is None):
            raise ConnectError(409, "device_offline", "that device is not connected")
        if u.active == to_id:
            return self.snapshot(user_id)
        target = self._device(u, to_id)
        old = u.active
        p, at = u.playback, now_ms()
        p.position, p.updated_at = p.position_now(at), at  # frozen here; the target resumes from it
        u.active, target.last_seq = to_id, 0
        u.version += 1
        u.last_publish = time.monotonic()  # the target gets a full timeout window to start publishing
        self._arm(user_id, u, self._time_left(u))
        if old:
            self._command(u, old, {"action": "transferAway", "fromDeviceId": from_id})
        snap = self.snapshot(user_id)
        self._command(u, to_id, {"action": "takeOver", "fromDeviceId": from_id, "state": snap})
        self._broadcast(u, state=True, devices=True)
        return snap

    def close_all(self) -> None:
        for u in self.users.values():
            for c in u.connections():
                c.close()
            for w in u.watchers:
                w.close()


def install_shutdown_hook(hub: ConnectHub) -> None:
    """End every event stream when the server is told to stop.

    uvicorn waits for open responses before it exits, and an event stream never ends by
    itself, so SIGTERM would hang. Chain onto uvicorn's handler (installed before lifespan
    startup) and close the streams on the loop.
    """
    if threading.current_thread() is not threading.main_thread():
        return
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        previous = signal.getsignal(sig)
        if not callable(previous):
            continue

        def handler(signum, frame, previous=previous):  # noqa: ANN001
            loop.call_soon_threadsafe(hub.close_all)
            previous(signum, frame)

        signal.signal(sig, handler)
