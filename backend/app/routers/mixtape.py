"""Mixtape mode: detected or manually edited tracklists for long YouTube uploads."""
from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends
from sqlmodel import Session

from .. import mixtape_parse as mp
from .. import schemas as s
from .. import soundcloud_service as sc
from .. import youtube_service as yt
from ..auth import CurrentUser, current_user
from ..cache import TTLCache
from ..db import get_engine, run_db
from ..errors import ApiError, not_found
from ..models import MixtapeOverride, utcnow
from ..titles import clean_title

router = APIRouter(prefix="/api/mixtape", dependencies=[Depends(current_user)])
info_cache: TTLCache[s.VideoInfo] = TTLCache(600)
log = logging.getLogger("bootleg.mixtape")


class EntriesBody(s.Camel):
    entries: list[s.MixtapeEntry]


async def _info(video_id: str) -> s.VideoInfo:
    if video_id.startswith("sc:"):  # a long SoundCloud upload: timestamps come from its description
        return await info_cache.get_or_set(video_id, lambda: sc.video_info(video_id))
    try:
        return await info_cache.get_or_set(video_id, lambda: yt.video_info(video_id))
    except yt.ExtractionError as exc:
        if yt.is_not_found(exc):
            raise not_found("video") from exc
        raise


def _override(video_id: str) -> list[s.MixtapeEntry] | None:
    """The saved tracklist; one saved before validation tightened and now unreadable is ignored."""
    with Session(get_engine()) as session:
        row = session.get(MixtapeOverride, video_id)
        if row is None:
            return None
        try:
            return [s.MixtapeEntry.model_validate(e) for e in json.loads(row.entries)]
        except ValueError:  # bad JSON, or a ValidationError
            log.warning("ignoring unreadable mixtape override for %s", video_id)
            return None


def _save(video_id: str, payload: str) -> None:
    with Session(get_engine()) as session:
        row = session.get(MixtapeOverride, video_id)
        if row:
            row.entries, row.updated_at = payload, utcnow()
            session.add(row)
        else:
            session.add(MixtapeOverride(video_id=video_id, entries=payload))
        session.commit()


def _delete(video_id: str) -> None:
    with Session(get_engine()) as session:
        row = session.get(MixtapeOverride, video_id)
        if row:
            session.delete(row)
            session.commit()


async def build(video_id: str) -> s.Mixtape:
    info = await _info(video_id)
    title, artist = clean_title(info.title, info.channel)
    override = await run_db(_override, video_id)
    source: str
    if override is not None:
        entries = override
        source = "manual"
    else:
        entries = mp.chapters_to_entries((c.title, c.start) for c in info.chapters)
        source = "chapters"
        if not entries:
            entries = mp.parse_timestamps(info.description, info.duration)
            source = "description" if entries else "none"
    return s.Mixtape(
        video_id=video_id,
        title=title,
        artist=artist,
        artwork_url=s.proxy_url(info.thumbnail),
        duration=info.duration,
        source=source,  # type: ignore[arg-type]
        entries=entries,
        tracks=mp.entries_to_tracks(
            entries, video_id=video_id, duration=info.duration, default_artist=artist,
            artwork_url=info.thumbnail, channel=info.channel,
            source="soundcloud" if video_id.startswith("sc:") else "youtube",
        ),
    )


@router.get("/{video_id}", response_model=s.Mixtape)
async def get_mixtape(video_id: str) -> s.Mixtape:
    return await build(video_id)


@router.put("/{video_id}", response_model=s.Mixtape)
async def put_mixtape(video_id: str, body: EntriesBody, _: CurrentUser) -> s.Mixtape:
    entries = [mp.normalize_entry(e) for e in body.entries]
    if any(not e.title or e.start < 0 for e in entries):
        raise ApiError(400, "every entry needs a title and a start >= 0")
    if any(b.start <= a.start for a, b in zip(entries, entries[1:])):
        raise ApiError(400, "entry starts must be strictly increasing")
    # Segment track ids are `{videoId}@{whole seconds}`: two starts in one second would share an id.
    if any(int(b.start) <= int(a.start) for a, b in zip(entries, entries[1:])):
        raise ApiError(422, "entry starts must be at least one whole second apart")
    info = await _info(video_id)
    if info.duration > 0 and any(e.start >= info.duration for e in entries):
        raise ApiError(422, f"every entry must start before the end of the video ({int(info.duration)} s)")
    # Build before saving: a list that cannot become tracks must never be stored for everyone.
    try:
        mp.entries_to_tracks(entries, video_id=video_id, duration=info.duration, default_artist="", artwork_url=None)
    except ValueError as exc:  # a pydantic ValidationError
        raise ApiError(422, "these entries cannot be turned into tracks") from exc
    payload = json.dumps([e.model_dump(by_alias=True) for e in entries], allow_nan=False)
    await run_db(_save, video_id, payload)
    return await build(video_id)


@router.delete("/{video_id}", response_model=s.Mixtape)
async def reset_mixtape(video_id: str, _: CurrentUser) -> s.Mixtape:
    await run_db(_delete, video_id)
    return await build(video_id)
