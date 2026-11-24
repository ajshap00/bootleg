"""Connect (cross-device playback): event stream, publish, commands, transfer, timeouts.

TestClient and httpx's ASGITransport wait for the app to finish a response, so the endless
event stream is driven as a raw ASGI call; the JSON requests go through ASGITransport on the
same loop."""
import asyncio
import json
import threading
import time

import httpx
import pytest

from app import connect as hub_mod
from app import db
from conftest import track

PC, PHONE, TAB = "pc-device-0001", "phone-device-01", "tablet-device-1"


class Stream:
    """One open `GET /api/connect/events` as a raw ASGI call."""

    def __init__(self, app, cookie: str, device: str, name: str = "Dev") -> None:
        self.app, self.events = app, asyncio.Queue()
        self.headers: dict[str, str] = {}
        self.status = 0
        self._disconnect = asyncio.Event()
        self._started = asyncio.Event()
        self._buf = ""
        qs = f"deviceId={device}&name={name}".encode()
        self.scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET",
            "scheme": "http", "path": "/api/connect/events", "raw_path": b"/api/connect/events",
            "query_string": qs, "root_path": "", "server": ("testserver", 80), "client": ("127.0.0.1", 1),
            "headers": [(b"host", b"testserver"), (b"cookie", cookie.encode()), (b"accept-encoding", b"gzip")],
        }

    async def __aenter__(self):
        self.task = asyncio.create_task(self.app(self.scope, self._receive, self._send))
        await asyncio.wait_for(self._started.wait(), 5)
        return self

    async def __aexit__(self, *exc):
        self._disconnect.set()
        await asyncio.wait_for(self.task, 5)

    async def _receive(self):
        await self._disconnect.wait()
        return {"type": "http.disconnect"}

    async def _send(self, message):
        if message["type"] == "http.response.start":
            self.status = message["status"]
            self.headers = {k.decode(): v.decode() for k, v in message["headers"]}
            if self.status != 200:
                await self.events.put(("error", self.status))
                self._started.set()
        elif message["type"] == "http.response.body":
            self._started.set()  # the first chunk follows registration with the hub
            self._buf += message.get("body", b"").decode()
            while "\n\n" in self._buf:
                block, self._buf = self._buf.split("\n\n", 1)
                await self._parse(block)

    async def _parse(self, block: str) -> None:
        if block.startswith(":"):
            await self.events.put(("ping", None))
            return
        fields = dict(line.split(": ", 1) for line in block.split("\n") if ": " in line)
        if "event" in fields:
            await self.events.put((fields["event"], json.loads(fields["data"])))

    async def next(self, kind: str, timeout: float = 2.0):
        """Next event of `kind`, skipping others."""
        deadline = time.monotonic() + timeout
        while True:
            ev, data = await asyncio.wait_for(self.events.get(), max(0.01, deadline - time.monotonic()))
            if ev == kind:
                return data

    async def none_of(self, kind: str, wait: float = 0.2) -> bool:
        try:
            await self.next(kind, wait)
            return False
        except TimeoutError:
            return True


async def _client(app, name="alice") -> tuple[httpx.AsyncClient, str]:
    c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", timeout=10)
    r = await c.post("/api/auth/login", json={"username": name, "password": "pw-12345"})
    assert r.status_code == 200, r.text
    return c, f"bootleg_session={c.cookies['bootleg_session']}"


def body(device: str, seq: int, **kw):
    t = track("abc12345678", title="Song A")
    base = {"deviceId": device, "seq": seq, "track": t, "queue": [t, track("def12345678", title="Song B")],
            "index": 0, "context": {"kind": "album", "label": "Album X", "route": "/album/1"},
            "position": 12.5, "playing": True, "rate": 1, "shuffle": False, "repeat": "off"}
    base.update(kw)
    return base


@pytest.fixture()
def app(client, make_user):
    make_user("alice")
    make_user("bob")
    return client.app


def test_state_on_connect_and_on_put(app):
    async def go():
        c, cookie = await _client(app)
        async with Stream(app, cookie, PHONE, "iPhone") as phone:
            first = await phone.next("state")
            assert first["activeDeviceId"] is None and first["track"] is None and first["queue"] == []
            devices = await phone.next("devices")
            assert [d["name"] for d in devices["devices"]] == ["iPhone"]

            r = await c.put("/api/connect/state", json=body(PC, 1))
            assert r.status_code == 200 and r.json()["accepted"] is True
            st = await phone.next("state")
            assert st["activeDeviceId"] == PC and st["track"]["title"] == "Song A"
            assert len(st["queue"]) == 2 and st["context"]["label"] == "Album X" and st["playing"] is True
            assert st["position"] == 12.5 and abs(st["serverTime"] - st["updatedAt"]) < 1000

            # heartbeat without a queue keeps the queue and does not resend it
            r = await c.put("/api/connect/state", json=body(PC, 2, queue=None, position=22.0))
            st = await phone.next("state")
            assert st["position"] == 22.0 and "queue" not in st
            full = (await c.get("/api/connect/state")).json()
            assert len(full["queue"]) == 2 and {d["id"] for d in full["devices"]} == {PC, PHONE}
        await c.aclose()

    asyncio.run(go())


def test_stream_headers_and_no_gzip(app):
    async def go():
        _, cookie = await _client(app)
        async with Stream(app, cookie, PHONE) as phone:
            await phone.next("state")
            assert phone.headers["content-type"].startswith("text/event-stream")
            assert phone.headers["x-accel-buffering"] == "no"
            assert "no-cache" in phone.headers["cache-control"]
            assert "content-encoding" not in phone.headers

    asyncio.run(go())


def test_heartbeat_ping(app, monkeypatch):
    monkeypatch.setattr(hub_mod, "HEARTBEAT_SECONDS", 0.05)

    async def go():
        _, cookie = await _client(app)
        async with Stream(app, cookie, PHONE) as phone:
            await phone.next("ping", 1)

    asyncio.run(go())


def test_stale_seq_ignored_and_non_active_rejected(app):
    async def go():
        c, _ = await _client(app)
        assert (await c.put("/api/connect/state", json=body(PC, 5))).json()["accepted"]
        r = await c.put("/api/connect/state", json=body(PC, 4, position=99))
        assert r.status_code == 200 and r.json()["accepted"] is False
        assert (await c.get("/api/connect/state")).json()["position"] == 12.5
        r = await c.put("/api/connect/state", json=body(PHONE, 1))
        assert r.status_code == 409 and r.json()["error"] == "not_active"
        r = await c.put("/api/connect/state", json=body(PHONE, 1, claim=True))
        assert r.status_code == 200 and r.json()["state"]["activeDeviceId"] == PHONE
        await c.aclose()

    asyncio.run(go())


def test_command_routed_to_active_device_only(app):
    async def go():
        c, cookie = await _client(app)
        r = await c.post("/api/connect/command", json={"deviceId": PHONE, "action": "pause"})
        assert r.status_code == 409 and r.json()["error"] == "no_active_device"
        async with Stream(app, cookie, PC) as pc, Stream(app, cookie, PHONE) as phone:
            await c.put("/api/connect/state", json=body(PC, 1))
            r = await c.post("/api/connect/command", json={"deviceId": PHONE, "action": "seek", "position": 42})
            assert r.status_code == 200
            cmd = await pc.next("command")
            assert cmd["action"] == "seek" and cmd["position"] == 42 and cmd["fromDeviceId"] == PHONE
            assert await phone.none_of("command")
        # active device's stream gone: commands cannot be delivered
        r = await c.post("/api/connect/command", json={"deviceId": PHONE, "action": "next"})
        assert r.status_code == 409
        await c.aclose()

    asyncio.run(go())


def test_transfer_flips_active_and_emits_commands(app):
    async def go():
        c, cookie = await _client(app)
        async with Stream(app, cookie, PC) as pc, Stream(app, cookie, PHONE) as phone:
            await c.put("/api/connect/state", json=body(PC, 1))
            r = await c.post("/api/connect/transfer", json={"deviceId": PHONE, "toDeviceId": PHONE})
            assert r.status_code == 200
            snap = r.json()
            assert snap["activeDeviceId"] == PHONE and snap["position"] >= 12.5 and len(snap["queue"]) == 2
            assert (await pc.next("command"))["action"] == "transferAway"
            take = await phone.next("command")
            assert take["action"] == "takeOver" and take["state"]["track"]["title"] == "Song A"
            devices = (await c.get("/api/connect/state")).json()["devices"]
            assert [d["id"] for d in devices if d["isActive"]] == [PHONE]
            # the old device's in-flight PUT bounces; the new one publishes from seq 1
            assert (await c.put("/api/connect/state", json=body(PC, 2))).status_code == 409
            assert (await c.put("/api/connect/state", json=body(PHONE, 1))).json()["accepted"]
            # transfer to a device that is not connected
            r = await c.post("/api/connect/transfer", json={"deviceId": PHONE, "toDeviceId": TAB})
            assert r.status_code == 409 and r.json()["error"] == "device_offline"
        await c.aclose()

    asyncio.run(go())


def test_active_device_times_out_keeping_state(app, monkeypatch):
    monkeypatch.setattr(hub_mod, "OFFLINE_SECONDS", 0.2)

    async def go():
        c, cookie = await _client(app)
        async with Stream(app, cookie, PHONE) as phone:
            await phone.next("state")
            await c.put("/api/connect/state", json=body(PC, 1))
            assert (await phone.next("state"))["activeDeviceId"] == PC
            st = await phone.next("state", timeout=2)  # timer fires with no heartbeat
            assert st["activeDeviceId"] is None and st["playing"] is False
            assert st["track"]["title"] == "Song A" and st["position"] >= 12.5
            # anyone may resume it now
            assert (await c.put("/api/connect/state", json=body(PHONE, 1))).json()["accepted"]
        await c.aclose()

    asyncio.run(go())


def test_users_isolated(app):
    async def go():
        a, a_cookie = await _client(app, "alice")
        b, _ = await _client(app, "bob")
        async with Stream(app, a_cookie, PHONE) as phone:
            await phone.next("state")
            await phone.next("devices")
            assert (await b.put("/api/connect/state", json=body(PC, 1))).status_code == 200
            assert await phone.none_of("state") and await phone.none_of("devices", 0.05)
            assert (await a.get("/api/connect/state")).json()["activeDeviceId"] is None
            assert (await b.get("/api/connect/state")).json()["activeDeviceId"] == PC
        await a.aclose()
        await b.aclose()

    asyncio.run(go())


def test_auth_and_validation(app):
    async def go():
        anon = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver")
        assert (await anon.get("/api/connect/state")).status_code == 401
        async with Stream(app, "", PHONE) as s:
            assert await s.next("error") == 401
        c, cookie = await _client(app)
        async with Stream(app, cookie, "bad id!") as s:
            assert await s.next("error") == 422
        big = body(PC, 1, queue=[track(f"v{i:010d}") for i in range(201)])
        assert (await c.put("/api/connect/state", json=big)).status_code == 422
        huge = body(PC, 1, track=track("abc12345678", title="x" * 600_000))
        assert (await c.put("/api/connect/state", json=huge)).status_code == 413
        await anon.aclose()
        await c.aclose()

    asyncio.run(go())


def test_reconnect_replaces_and_cap_evicts_oldest(app, monkeypatch):
    monkeypatch.setattr(hub_mod, "MAX_CONNECTIONS", 3)

    async def go():
        c, cookie = await _client(app)
        async with Stream(app, cookie, PHONE) as old:
            await old.next("state")
            async with Stream(app, cookie, PHONE) as new:
                await new.next("state")
                assert (await old.next("bye"))["reason"] == "replaced"
                await asyncio.wait_for(old.task, 2)  # replaced stream ends
                devs = (await c.get("/api/connect/state")).json()["devices"]
                assert [d["online"] for d in devs] == [True]
                async with Stream(app, cookie, PC) as s2, Stream(app, cookie, TAB) as s3:
                    await s3.next("state")
                    async with Stream(app, cookie, "fourth-device-1") as s4:
                        await s4.next("state")
                        assert (await new.next("bye"))["reason"] == "evicted"
                        await asyncio.wait_for(new.task, 2)  # oldest evicted at the cap
                        online = [d["id"] for d in (await c.get("/api/connect/state")).json()["devices"] if d["online"]]
                        assert sorted(online) == sorted([PC, TAB, "fourth-device-1"])
        await c.aclose()

    asyncio.run(go())


def test_close_all_ends_streams(app):
    async def go():
        _, cookie = await _client(app)
        async with Stream(app, cookie, PHONE) as s:
            await s.next("state")
            app.state.connect.close_all()
            await asyncio.wait_for(s.task, 2)
            assert await s.none_of("bye", 0.05)  # shutdown: no bye, so clients reconnect

    asyncio.run(go())


def test_client_gone_before_first_byte_leaves_no_ghost(app):
    async def go():
        c, cookie = await _client(app)
        s = Stream(app, cookie, PHONE)
        s._disconnect.set()
        await asyncio.wait_for(s.app(s.scope, s._receive, s._send), 5)
        devices = (await c.get("/api/connect/state")).json()["devices"]
        assert not any(d["online"] for d in devices)
        await c.aclose()

    asyncio.run(go())


def test_stream_never_touches_db_on_loop_and_slow_db_does_not_stall(app, monkeypatch):
    """Auth reads run on worker threads; the stream and hub never touch the database."""
    from app import auth

    on_loop: list[str] = []
    real = db.get_engine

    def guarded():
        try:
            asyncio.get_running_loop()
            on_loop.append(threading.current_thread().name)
        except RuntimeError:
            time.sleep(0.4)  # slow database, off the loop
        return real()

    monkeypatch.setattr(auth, "get_engine", guarded)

    async def tick_gap(stop: asyncio.Event) -> float:
        worst, last = 0.0, time.monotonic()
        while not stop.is_set():
            await asyncio.sleep(0.01)
            now = time.monotonic()
            worst, last = max(worst, now - last), now
        return worst

    async def go():
        c, cookie = await _client(app)
        stop = asyncio.Event()
        beat = asyncio.create_task(tick_gap(stop))
        async with Stream(app, cookie, PHONE) as phone, Stream(app, cookie, TAB) as tab:
            await phone.next("state", 3)
            await tab.next("state", 3)
            rs = await asyncio.gather(*(c.put("/api/connect/state", json=body(PC, i + 1)) for i in range(4)))
            assert all(r.status_code == 200 for r in rs)
            await phone.next("state", 3)
        stop.set()
        await c.aclose()
        return await beat

    gap = asyncio.run(go())
    assert on_loop == []
    assert gap < 0.25


def test_queue_ids_and_counts_published(app):
    async def go():
        c, cookie = await _client(app)
        async with Stream(app, cookie, PC) as pc, Stream(app, cookie, PHONE) as phone:
            await phone.next("state")
            r = await c.put("/api/connect/state", json=body(PC, 1, queueIds=["qa1", "qa2"], nextUpCount=1, upcomingTotal=7))
            assert r.status_code == 200, r.text
            st = await phone.next("state")
            assert st["queueIds"] == ["qa1", "qa2"] and st["nextUpCount"] == 1 and st["upcomingTotal"] == 7
            # heartbeat: counts follow every PUT, ids stay with the kept queue
            await c.put("/api/connect/state", json=body(PC, 2, queue=None, nextUpCount=0, upcomingTotal=6))
            st = await phone.next("state")
            assert "queueIds" not in st and st["nextUpCount"] == 0 and st["upcomingTotal"] == 6
            assert (await c.get("/api/connect/state")).json()["queueIds"] == ["qa1", "qa2"]
            # a queue without ids (older client) clears them
            await c.put("/api/connect/state", json=body(PC, 3))
            assert (await c.get("/api/connect/state")).json()["queueIds"] == []
            # transfer carries ids with the queue
            await c.put("/api/connect/state", json=body(PC, 4, queueIds=["qb1", "qb2"]))
            snap = (await c.post("/api/connect/transfer", json={"deviceId": PHONE, "toDeviceId": PHONE})).json()
            assert snap["queueIds"] == ["qb1", "qb2"] and len(snap["queue"]) == 2
            assert (await pc.next("command"))["action"] == "transferAway"
            # ids must match the queue one to one, and need a queue
            bad = body(PHONE, 1, queueIds=["only-one"])
            assert (await c.put("/api/connect/state", json=bad)).status_code == 422
            bad = body(PHONE, 1, queue=None, queueIds=["qa1"])
            assert (await c.put("/api/connect/state", json=bad)).status_code == 422
            bad = body(PHONE, 1, queueIds=["ok", "not ok!"])
            assert (await c.put("/api/connect/state", json=bad)).status_code == 422
        await c.aclose()

    asyncio.run(go())


def test_queue_commands_forwarded_to_active_device(app):
    async def go():
        c, cookie = await _client(app)
        x = track("xyz12345678", title="Song X")
        async with Stream(app, cookie, PC) as pc, Stream(app, cookie, PHONE) as phone:
            await c.put("/api/connect/state", json=body(PC, 1, queueIds=["qa1", "qa2"]))
            cmds = [
                {"action": "queueAdd", "tracks": [x], "itemIds": ["rph1"], "at": "end"},
                {"action": "queueAdd", "tracks": [x], "itemIds": ["rph2"], "at": "next"},
                {"action": "queueRemove", "itemId": "rph1"},
                {"action": "queueMove", "itemId": "qa2", "toIndex": 0},
                {"action": "playQueueItem", "itemId": "qa2"},
                {"action": "clearNextUp"},
                {"action": "next"},
            ]
            for cmd in cmds:
                r = await c.post("/api/connect/command", json={"deviceId": PHONE, **cmd})
                assert r.status_code == 200, (cmd, r.text)
            got = [await pc.next("command") for _ in cmds]
            assert [g["action"] for g in got] == [cmd["action"] for cmd in cmds]  # in order
            add = got[0]
            assert add["tracks"][0]["title"] == "Song X" and add["tracks"][0]["videoId"] == "xyz12345678"
            assert add["itemIds"] == ["rph1"] and add["at"] == "end" and add["fromDeviceId"] == PHONE
            assert got[3]["itemId"] == "qa2" and got[3]["toIndex"] == 0
            assert "tracks" not in got[2] and "position" not in got[2]
            assert await phone.none_of("command")
        await c.aclose()

    asyncio.run(go())


def test_queue_command_validation(app):
    async def go():
        c, cookie = await _client(app)
        x = track("xyz12345678", title="Song X")
        bad = [
            {"action": "queueAdd", "tracks": [x], "at": "end"},  # no ids: the sender could not undo
            {"action": "queueAdd", "tracks": [x], "itemIds": ["a", "b"], "at": "end"},
            {"action": "queueAdd", "tracks": [], "itemIds": [], "at": "end"},
            {"action": "queueAdd", "tracks": [x], "itemIds": ["a"], "at": "middle"},
            {"action": "queueAdd", "tracks": [x] * 201, "itemIds": [f"i{n}" for n in range(201)], "at": "end"},
            {"action": "queueRemove"},
            {"action": "queueRemove", "itemId": "has space"},
            {"action": "queueMove", "itemId": "qa1"},
            {"action": "queueMove", "itemId": "qa1", "toIndex": -1},
            {"action": "playQueueItem"},
            {"action": "shuffleEverything"},
        ]
        async with Stream(app, cookie, PC) as pc:
            await c.put("/api/connect/state", json=body(PC, 1))
            for cmd in bad:
                r = await c.post("/api/connect/command", json={"deviceId": PHONE, **cmd})
                assert r.status_code == 422, cmd
            assert await pc.none_of("command")
        # valid, but nobody is playing
        r = await c.post("/api/connect/command", json={"deviceId": PHONE, "action": "queueRemove", "itemId": "qa1"})
        assert r.status_code == 409 and r.json()["error"] == "no_active_device"
        await c.aclose()

    asyncio.run(go())


def test_active_device_closing_its_stream_times_out_sooner(app, monkeypatch):
    monkeypatch.setattr(hub_mod, "CLOSED_GRACE_SECONDS", 0.2)

    async def go():
        c, cookie = await _client(app)
        async with Stream(app, cookie, PHONE) as phone:
            await phone.next("state")
            async with Stream(app, cookie, PC) as pc:
                await pc.next("state")
                await c.put("/api/connect/state", json=body(PC, 1))
                assert (await phone.next("state"))["activeDeviceId"] == PC
            # the PC's stream closed: far sooner than OFFLINE_SECONDS (30 s), it stops being active
            st = await phone.next("state", timeout=2)
            assert st["activeDeviceId"] is None and st["playing"] is False
            r = await c.post("/api/connect/command", json={"deviceId": PHONE, "action": "play"})
            assert r.status_code == 409 and r.json()["error"] == "no_active_device"
        await c.aclose()

    asyncio.run(go())


def test_publish_stamps_sample_time_within_bounds_and_accepts_rate_zero(app, monkeypatch):
    h = hub_mod.ConnectHub()
    monkeypatch.setattr(hub_mod, "now_ms", lambda: 100_000)

    def put(seq, **extra):
        h.publish(1, PC, seq, {"track": track("abc12345678"), "position": 10.0, "playing": True, **extra})
        return h.session(1).playback

    assert put(1, at=99_400).updated_at == 99_400  # upload delay removed
    assert put(2, at=95_000).updated_at == 100_000  # too old: a skewed clock, use arrival
    assert put(3, at=100_500).updated_at == 100_000  # from the future: use arrival
    assert put(4).updated_at == 100_000  # older clients send no `at`
    p = put(5, rate=0.0)  # loading/buffering: playing stays the intent, position holds
    assert p.playing and p.position_now(105_000) == 10.0

    async def go():
        c, _ = await _client(app)
        r = await c.put("/api/connect/state", json=body(PC, 1, track=track("abc12345678"), rate=0, at=1))
        assert r.status_code == 200
        await c.aclose()

    asyncio.run(go())
