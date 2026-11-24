"""Connect: cross-device playback sync. Server-Sent Events down, small JSON requests up.

Handlers are `async def` on purpose: the hub's state and asyncio events live on the loop.
None of them touches the database; auth runs in its own short session (threadpool), and the
event stream holds no session at all.
"""
from __future__ import annotations

import asyncio
import json
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import Field, model_validator

from .. import connect as hub_mod
from .. import schemas as s
from ..auth import CurrentUser, current_user
from ..connect import ConnectError, ConnectHub
from ..errors import ApiError
from ..overrides import apply, cached

router = APIRouter(prefix="/api/connect", dependencies=[Depends(current_user)])

DEVICE_ID = r"^[A-Za-z0-9_-]{8,64}$"
MAX_BODY = 512 * 1024
DeviceId = Annotated[str, Field(pattern=DEVICE_ID)]
# A queue entry's id on the publishing device (`QueueItem.uid`); stable while the entry exists.
ItemId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]


class ContextBody(s.Camel):
    kind: str = Field(default="other", max_length=32)
    label: str = Field(default="", max_length=200)
    route: str | None = Field(default=None, max_length=500)


class StateBody(s.Camel):
    device_id: DeviceId
    seq: int = Field(ge=1)
    claim: bool = False
    track: s.Track | None = None
    queue: list[s.Track] | None = Field(default=None, max_length=hub_mod.MAX_QUEUE)
    queue_ids: list[ItemId] | None = Field(default=None, max_length=hub_mod.MAX_QUEUE)
    index: int = Field(default=0, ge=0)
    next_up_count: int = Field(default=0, ge=0)
    upcoming_total: int | None = Field(default=None, ge=0)
    context: ContextBody | None = None
    position: float = Field(default=0, ge=0)
    playing: bool = False
    # 0 while loading or buffering: `playing` stays the user's intent, but the position holds still.
    rate: float = Field(default=1.0, ge=0, le=4)
    shuffle: bool = False
    repeat: Literal["off", "all", "one"] = "off"
    # Server-clock ms when `position` was read on the publisher; the hub clamps it (see publish).
    at: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _ids_match_queue(self) -> StateBody:
        if self.queue_ids is not None and (self.queue is None or len(self.queue_ids) != len(self.queue)):
            raise ValueError("queueIds must be sent with queue, one id per track")
        return self


# Fields each action needs. Queue edits name entries by id, never by index, so an edit made
# against a slightly stale queue cannot hit the wrong entry.
_COMMAND_FIELDS: dict[str, tuple[str, ...]] = {
    "queueAdd": ("tracks", "item_ids", "at"),
    "queueRemove": ("item_id",),
    "queueMove": ("item_id", "to_index"),
    "playQueueItem": ("item_id",),
}


class CommandBody(s.Camel):
    device_id: DeviceId
    action: Literal[
        "play", "pause", "next", "prev", "seek",
        "queueAdd", "queueRemove", "queueMove", "playQueueItem", "clearNextUp",
    ]
    position: float | None = Field(default=None, ge=0)
    tracks: list[s.Track] | None = Field(default=None, min_length=1, max_length=hub_mod.MAX_QUEUE)
    item_ids: list[ItemId] | None = Field(default=None, max_length=hub_mod.MAX_QUEUE)
    at: Literal["next", "end"] | None = None
    item_id: ItemId | None = None
    to_index: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _required_fields(self) -> CommandBody:
        missing = [f for f in _COMMAND_FIELDS.get(self.action, ()) if getattr(self, f) is None]
        if missing:
            raise ValueError(f"{self.action} needs {', '.join(missing)}")
        if self.tracks is not None and (self.item_ids is None or len(self.item_ids) != len(self.tracks)):
            raise ValueError("itemIds must have one id per track")
        return self


class TransferBody(s.Camel):
    device_id: DeviceId
    to_device_id: DeviceId


def hub(request: Request) -> ConnectHub:
    return request.app.state.connect


Hub = Annotated[ConnectHub, Depends(hub)]


async def _cap_body(request: Request) -> None:
    if len(await request.body()) > MAX_BODY:
        raise ApiError(413, "payload too large")


def _raise(e: ConnectError) -> ApiError:
    return ApiError(e.status, e.message, e.code)


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'), allow_nan=False)}\n\n"


@router.get("/events")
async def events(
    user: CurrentUser,
    h: Hub,
    device_id: Annotated[str, Query(alias="deviceId", pattern=DEVICE_ID)],
    name: Annotated[str, Query(max_length=40)] = "",
) -> StreamingResponse:
    uid = user.id
    assert uid is not None

    async def stream():
        # Registered inside the generator: its `finally` is then guaranteed to run, even when
        # the client drops before the first byte.
        conn = h.connect(uid, device_id, name.strip() or "Unknown device")
        try:
            yield "retry: 3000\n\n"
            while not conn.closed:
                conn.wake.clear()
                h.sweep(uid)
                if conn.state_dirty:
                    conn.state_dirty = False
                    rev = h.session(uid).playback.queue_rev
                    yield _sse("state", h.snapshot(uid, include_queue=conn.sent_queue_rev != rev))
                    conn.sent_queue_rev = rev
                if conn.devices_dirty:
                    conn.devices_dirty = False
                    yield _sse("devices", h.devices_payload(uid))
                while conn.commands:
                    yield _sse("command", conn.commands.popleft())
                if conn.closed or conn.state_dirty or conn.devices_dirty or conn.commands:
                    continue
                try:
                    await asyncio.wait_for(conn.wake.wait(), hub_mod.HEARTBEAT_SECONDS)
                except TimeoutError:
                    yield ": ping\n\n"
            if conn.bye:
                yield _sse("bye", {"reason": conn.bye})
        finally:
            h.disconnect(uid, conn)

    headers = {"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"}
    return StreamingResponse(stream(), media_type="text/event-stream", headers=headers)


@router.get("/state")
async def get_state(user: CurrentUser, h: Hub) -> dict:
    assert user.id is not None
    h.sweep(user.id)
    return {**h.snapshot(user.id), "devices": h.devices_payload(user.id)["devices"]}


@router.put("/state", dependencies=[Depends(_cap_body)])
async def put_state(body: StateBody, user: CurrentUser, h: Hub) -> dict:
    assert user.id is not None
    body = apply(body, cached())  # corrected track details (in memory: no database here)
    payload = body.model_dump(by_alias=True, exclude={"device_id", "seq", "claim"})
    if body.queue is None:
        payload.pop("queue")
        payload.pop("queueIds")
    try:
        accepted = h.publish(user.id, body.device_id, body.seq, payload, claim=body.claim)
    except ConnectError as e:
        raise _raise(e) from None
    return {"accepted": accepted, "state": h.snapshot(user.id, include_queue=False)}


@router.post("/command", dependencies=[Depends(_cap_body)])
async def post_command(body: CommandBody, user: CurrentUser, h: Hub) -> dict:
    assert user.id is not None
    try:
        fields = apply(body, cached()).model_dump(by_alias=True, exclude={"device_id", "action"})
        h.command(user.id, body.device_id, body.action, {k: v for k, v in fields.items() if v is not None})
    except ConnectError as e:
        raise _raise(e) from None
    return {"ok": True}


@router.post("/transfer", dependencies=[Depends(_cap_body)])
async def post_transfer(body: TransferBody, user: CurrentUser, h: Hub) -> dict:
    assert user.id is not None
    try:
        return h.transfer(user.id, body.device_id, body.to_device_id)
    except ConnectError as e:
        raise _raise(e) from None
