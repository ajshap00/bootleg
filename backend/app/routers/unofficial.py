"""Unofficial releases: mixtapes that exist only off streaming (MusicBrainz + YouTube)."""
from __future__ import annotations

import re
import uuid

from fastapi import APIRouter, Depends, Request

from .. import genius
from .. import musicbrainz as mb
from .. import schemas as s
from .. import unofficial
from ..auth import current_user
from ..cache import BoundedDict
from ..errors import ApiError, not_found
from ..overrides import apply_overrides
from .catalog import artist_page

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
_GENIUS_ID = re.compile(r"genius:\d{1,12}")  # a Genius project (no MusicBrainz group)
# The last list served per artist page: album suggestions read it and never trigger the lookups.
listed: BoundedDict[str, list[s.UnofficialRelease]] = BoundedDict(256)


@router.get("/artist/{browse_id}/unofficial", response_model=list[s.UnofficialRelease])
async def artist_unofficial(browse_id: str, request: Request) -> list[s.UnofficialRelease]:
    page = await artist_page(browse_id)
    official = [a.title for a in page.albums + page.singles]
    releases = await unofficial.list_releases(request.app.state.http, page.name, official)
    listed[browse_id] = releases
    return releases


@router.get("/unofficial/{release_group_id}", response_model=s.UnofficialTape)
async def unofficial_tape(release_group_id: str, request: Request) -> s.UnofficialTape:
    if not _GENIUS_ID.fullmatch(release_group_id):
        try:
            uuid.UUID(release_group_id)
        except ValueError:
            raise not_found("release") from None
    try:
        return await apply_overrides(await unofficial.resolve(request.app.state.http, release_group_id))
    except (mb.MusicBrainzError, genius.GeniusError) as exc:
        raise ApiError(502, str(exc)) from exc
    except unofficial.ReleaseNotFound:
        raise not_found("release") from None
