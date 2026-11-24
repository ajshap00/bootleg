"""Track overrides: corrected song details (title, artist and artist links, album, explicit,
track number, artwork), album artwork overrides, and the Edit Details helpers (album and artwork
suggestions, artwork upload).

Global on this private server: every user sees an override and any logged-in user may edit it.
Applying them is `overrides.py`; this router only reads and writes the tables.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import time
from pathlib import Path

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from sqlalchemy import text
from sqlmodel import Session, select

from .. import album_suggest, custom_albums, overrides
from .. import artwork_suggest as art
from .. import schemas as s
from .. import spotify_catalog as spc
from .. import spotify_search as ss
from ..auth import CurrentUser, DbSession, current_user
from ..config import settings
from ..db import get_engine, run_db
from ..errors import ApiError
from ..models import AlbumOverride, SavedAlbum, SavedArtist, TrackOverride, TrackRow, User, utcnow
from ..tracks_repo import iso, load_tracks, row_to_track, upsert_track
from . import catalog
from . import unofficial as unofficial_router
from .playlists import MAX_COVER, _image_ext

log = logging.getLogger("bootleg.track_overrides")
router = APIRouter(prefix="/api/track-overrides", dependencies=[Depends(current_user)])

_CHANNEL_ID = re.compile(r"UC[A-Za-z0-9_-]{20,30}")
_TEXT = ("title", "artist", "album", "album_id")
_FIELDS = (*_TEXT, "artist_ids", "explicit", "track_number", "artwork_url")


def _out(session: Session, track_id: str) -> s.TrackOverride:
    row = session.get(TrackOverride, track_id)
    stored = session.get(TrackRow, track_id)
    original = row_to_track(stored) if stored else None
    track = overrides.apply_track(original, overrides.current(session), overrides.album_arts(session)) if original else None
    if row is None:
        return s.TrackOverride(track_id=track_id, edited=False, original=original, track=track)
    user = session.get(User, row.updated_by) if row.updated_by is not None else None
    return s.TrackOverride(
        track_id=track_id, edited=True, title=row.title, artist=row.artist,
        artist_ids=json.loads(row.artist_ids) if row.artist_ids is not None else None,
        album=row.album, album_id=row.album_id, explicit=row.explicit, track_number=row.track_number,
        artwork_url=row.artwork_url, updated_by=user.username if user else None, updated_at=iso(row.updated_at),
        original=original, track=track,
    )


# ------------------------------------------------------------------ suggestions (before the catch-all)

@router.get("/albums", response_model=list[s.AlbumSuggestion])
async def album_suggestions(
    user: CurrentUser, q: str = Query("", max_length=300), artist_ids: str = Query("", max_length=1000),
) -> list[s.AlbumSuggestion]:
    """Albums matching `q` from your custom albums, the linked artists' releases (cached artist
    pages and unofficial lists only) and your library. No network."""
    ids = [i for i in (x.strip() for x in artist_ids.split(",")) if i][:10]
    found: list[s.AlbumSuggestion] = []

    def from_db() -> tuple[list[custom_albums.CustomAlbum], list[s.AlbumSuggestion]]:
        with Session(get_engine()) as session:
            return custom_albums.groups(session), album_suggest.library(session, user.id, q, ids)

    groups, library = await run_db(from_db)
    for g in groups:
        if q.strip() or not ids or g.artist_id in ids or g.linked & set(ids):
            found.append(s.AlbumSuggestion(album_id=g.id, title=g.title, artist=g.artist, artist_id=g.artist_id,
                                           artwork_url=g.artwork_url, source="custom", track_count=len(g.tracks)))
    for aid in ids:
        page = catalog.artist_cache.get(aid) or catalog.last_artist_pages.get(aid)
        if page is not None:
            found.extend(s.AlbumSuggestion(album_id=a.browse_id, title=a.title, artist=a.artist or page.name,
                                           artist_id=aid, year=a.year, artwork_url=a.artwork_url, kind=a.kind,
                                           source="artist")
                         for a in page.albums + page.singles)
        found.extend(s.AlbumSuggestion(album_id=f"{catalog.UNOFFICIAL_PREFIX}{r.id}", title=r.title,
                                       artist=page.name if page else "", artist_id=aid, year=r.year,
                                       artwork_url=r.artwork_url, kind="mixtape", source="artist")
                     for r in unofficial_router.listed.get(aid, []))
    found.extend(library)
    return await overrides.apply_overrides(album_suggest.rank(q, found))


@router.get("/artwork/search", response_model=list[s.ArtworkSuggestion])
async def artwork_search(request: Request,
                         q: str = Query(..., min_length=2, max_length=200)) -> list[s.ArtworkSuggestion]:
    """Free-text artwork search over Spotify, Apple, SoundCloud and Genius (up to 30 deduped results)."""
    text = " ".join(q.split())
    if len(text) < 2:
        raise ApiError(422, "search text is too short")
    return await art.free_search(text, request.app.state.http)


@router.get("/artwork", response_model=list[s.ArtworkSuggestion])
async def artwork_suggestions(
    track_id: str | None = Query(None, max_length=200), album_id: str | None = Query(None, max_length=200),
    title: str = Query("", max_length=300), artist: str = Query("", max_length=300),
    artist_ids: str = Query("", max_length=1000), more: bool = Query(False),
) -> list[s.ArtworkSuggestion]:
    """Alternative artwork for a song (`track_id`, the stored original) or an album (`album_id`).
    `title`/`artist` describe a song or album the server has not stored. `more` widens the catalog
    searches and returns all (up to 40 per artist) of the linked artists' releases."""
    ids = [i for i in (x.strip() for x in artist_ids.split(",")) if i][:10]
    if album_id:
        return await _album_artwork(album_id, title, artist, ids, more)
    if not track_id:
        raise ApiError(422, "send track_id or album_id")
    stored = await run_db(_stored_raw, track_id)
    ovs = await overrides.load()
    ov = ovs.get(track_id)
    items: list[s.ArtworkSuggestion] = []
    if stored is not None:
        if stored.artwork_url:
            items.append(s.ArtworkSuggestion(url=stored.artwork_url, label="Original", source="original"))
        served = overrides.apply_track(stored, ovs, {})  # the album it belongs to now, without art overrides
        title = title or served.title
        artist = artist or served.artist
        ids = ids or ([served.artist_id] if served.artist_id else [])
        if served.album_id:
            album = await _album_original(served.album_id)
            if album and album.artwork_url:
                items.append(s.ArtworkSuggestion(url=album.artwork_url, label=album.title, source="album"))
        items += art.youtube_thumbs(stored)
    elif ov is not None and ov.artwork_url:
        items.append(s.ArtworkSuggestion(url=ov.artwork_url, label="Current", source="original"))
    items += await art.spotify(title, artist, albums=False, more=more)
    items += await art.apple(title, artist, albums=False, more=more)
    items += await _artist_artwork(ids, more)
    return art.dedupe(items)


def _stored_raw(track_id: str) -> s.Track | None:
    with Session(get_engine()) as session:
        row = session.get(TrackRow, track_id)
        return row_to_track(row) if row else None


async def _album_original(album_id: str) -> s.AlbumPage | None:
    """An album page as cached (no override), or the custom album with its first song's own art."""
    if album_id.startswith(overrides.CUSTOM_PREFIX):
        def find() -> s.AlbumPage | None:
            with Session(get_engine()) as session:
                g = custom_albums.find(session, album_id)
                return g.page().model_copy(update={"artwork_url": g.original_artwork_url}) if g else None
        return await run_db(find)
    return catalog.album_cache.get(album_id)


async def _album_artwork(album_id: str, title: str, artist: str, ids: list[str],
                         more: bool = False) -> list[s.ArtworkSuggestion]:
    page = await _album_original(album_id)
    row = await run_db(_album_row, album_id)
    items: list[s.ArtworkSuggestion] = []
    original = (row.original_artwork_url if row else None) or (page.artwork_url if page else None)
    if original:
        items.append(s.ArtworkSuggestion(url=original, label="Original", source="original"))
    if page is not None:
        title, artist = title or page.title, artist or page.artist
        ids = ids or ([page.artist_id] if page.artist_id else [])
        raw = await run_db(_stored_many, [t.id for t in page.tracks])
        for t in page.tracks:
            src = raw.get(t.id, t)
            if src.artwork_url:
                items.append(s.ArtworkSuggestion(url=src.artwork_url, label=src.title, source="track"))
    items += await art.spotify(title, artist, albums=True, more=more)
    items += await art.apple(title, artist, albums=True, more=more)
    items += await _artist_artwork(ids, more)
    return art.dedupe(items)


def _stored_many(ids: list[str]) -> dict[str, s.Track]:
    with Session(get_engine()) as session:
        return load_tracks(session, ids, raw=True)


async def _artist_artwork(ids: list[str], more: bool = False) -> list[s.ArtworkSuggestion]:
    """Art of the linked artists' releases (cached artist pages) and their custom albums."""
    items: list[s.ArtworkSuggestion] = []
    for aid in ids:
        page = catalog.artist_cache.get(aid) or catalog.last_artist_pages.get(aid)
        if page is None:
            continue
        items += [s.ArtworkSuggestion(url=a.artwork_url, label=a.title, source="artist")
                  for a in page.albums + page.singles if a.artwork_url][:40 if more else 12]
    return items


# ------------------------------------------------------------------ artwork upload and album artwork

@router.post("/artwork/upload", response_model=s.ArtworkUpload)
async def upload_artwork(file: UploadFile = File(...)) -> s.ArtworkUpload:
    """Store an image (jpg, png or webp, at most 5 MB, like playlist covers); send the returned
    URL as a song's or album's `artworkUrl`."""
    data = await file.read(MAX_COVER + 1)
    if len(data) > MAX_COVER:
        raise ApiError(413, "artwork must be 5 MB or smaller")
    ext = _image_ext(data[:12])
    if ext is None:
        raise ApiError(415, "artwork must be a jpg, png or webp image")
    name = f"{art.UPLOAD_NAME}{secrets.token_hex(8)}.{ext}"

    def write() -> None:
        settings.covers_dir.mkdir(parents=True, exist_ok=True)
        (settings.covers_dir / name).write_bytes(data)

    await run_db(write)
    return s.ArtworkUpload(url=f"{art.UPLOAD_PREFIX}{name}")


def _drop_unused_upload(session: Session, url: str | None) -> None:
    """Delete an uploaded artwork file once no song or album override uses it."""
    name = art.uploaded_file(url)
    if name is None:
        return
    used = session.exec(select(TrackOverride.track_id).where(TrackOverride.artwork_url == url)).first() or \
        session.exec(select(AlbumOverride.album_id).where(AlbumOverride.artwork_url == url)).first()
    if used is None:
        (settings.covers_dir / name).unlink(missing_ok=True)


# An upload not used by any override after this long is deleted. Generous: the Edit Details
# sheet may stay open (upload done, not yet saved) for hours.
UPLOAD_GRACE = 24 * 3600.0
REAP_EVERY = 3600.0


def _referenced_uploads(session: Session) -> set[str]:
    """File names of uploaded artwork that any override (or a stored track) points at."""
    urls: set[str | None] = set(session.exec(select(TrackOverride.artwork_url)).all())
    for row in session.exec(select(AlbumOverride)).all():
        urls |= {row.artwork_url, row.original_artwork_url}
    urls |= {r[0] for r in session.execute(text(
        "SELECT json_extract(data, '$.artworkUrl') FROM tracks WHERE data LIKE :p"), {"p": f"%{art.UPLOAD_PREFIX}%"})}
    return {name for url in urls if (name := art.uploaded_file(url))}


def _db_in_data_dir() -> bool:
    """Whether the configured database (BOOTLEG_DB) lives in the data folder. A database kept
    elsewhere may not be the one whose overrides reference these covers (a test or second
    instance sharing the folder), so its view of "unused" must not delete anything."""
    path = settings.db_url.removeprefix("sqlite:///")
    try:
        return Path(path).resolve().is_relative_to(settings.data_dir.resolve())
    except (OSError, ValueError):
        return False


def reap_uploads(now: float | None = None) -> int:
    """Delete uploaded artwork files (`art-*` only; playlist covers are never touched) older than
    UPLOAD_GRACE that nothing references: uploads whose edit was never saved."""
    folder = settings.covers_dir
    if not folder.is_dir() or not _db_in_data_dir():
        return 0
    now = time.time() if now is None else now
    with Session(get_engine()) as session:
        used = _referenced_uploads(session)
    removed = 0
    for path in folder.glob(f"{art.UPLOAD_NAME}*"):
        try:
            if path.name not in used and path.is_file() and now - path.stat().st_mtime > UPLOAD_GRACE:
                path.unlink()
                removed += 1
        except OSError as exc:
            log.warning("could not reap %s: %s", path.name, exc)
    return removed


async def reap_uploads_forever() -> None:
    """`reap_uploads` now and every REAP_EVERY seconds (started by the app lifespan)."""
    while True:
        try:
            removed = await run_db(reap_uploads)
            if removed:
                log.info("deleted %d unused artwork uploads", removed)
        except Exception as exc:  # noqa: BLE001 - best effort; try again next round
            log.warning("artwork upload reaper failed: %s", exc)
        await asyncio.sleep(REAP_EVERY)


def _album_row(album_id: str) -> AlbumOverride | None:
    with Session(get_engine()) as session:
        return session.get(AlbumOverride, album_id)


def _album_out(session: Session, album_id: str) -> s.AlbumOverride:
    row = session.get(AlbumOverride, album_id)
    if row is None:
        return s.AlbumOverride(album_id=album_id, edited=False)
    user = session.get(User, row.updated_by) if row.updated_by is not None else None
    return s.AlbumOverride(album_id=album_id, edited=True, artwork_url=row.artwork_url,
                           original_artwork_url=row.original_artwork_url,
                           updated_by=user.username if user else None, updated_at=iso(row.updated_at))


@router.get("/album-art/{album_id:path}", response_model=s.AlbumOverride)
def get_album_override(album_id: str, session: DbSession) -> s.AlbumOverride:
    return _album_out(session, album_id)


@router.put("/album-art/{album_id:path}", response_model=s.AlbumOverride)
async def put_album_override(album_id: str, body: s.AlbumOverrideBody, user: CurrentUser) -> s.AlbumOverride:
    if not album_id or len(album_id) > 200:
        raise ApiError(422, "bad album id")
    if not body.artwork_url:
        return await run_db(_delete_album_override, album_id)
    try:
        url = art.served(body.artwork_url)
    except art.InvalidArtwork as exc:
        raise ApiError(422, str(exc)) from exc
    page = await _album_original(album_id)

    def write() -> s.AlbumOverride:
        with Session(get_engine()) as session:
            row = session.get(AlbumOverride, album_id) or AlbumOverride(album_id=album_id)
            old = row.artwork_url
            row.original_artwork_url = row.original_artwork_url or (page.artwork_url if page else None)
            row.artwork_url, row.updated_by, row.updated_at = url, user.id, utcnow()
            session.add(row)
            session.commit()
            if old != url:
                _drop_unused_upload(session, old)
            overrides.reload(session)
            return _album_out(session, album_id)

    return await run_db(write)


def _delete_album_override(album_id: str) -> s.AlbumOverride:
    with Session(get_engine()) as session:
        row = session.get(AlbumOverride, album_id)
        if row is not None:
            old = row.artwork_url
            session.delete(row)
            session.commit()
            _drop_unused_upload(session, old)
            overrides.reload(session)
        return _album_out(session, album_id)


@router.delete("/album-art/{album_id:path}", response_model=s.AlbumOverride)
async def delete_album_override(album_id: str) -> s.AlbumOverride:
    return await run_db(_delete_album_override, album_id)


# ------------------------------------------------------------------ track overrides

@router.get("/{track_id:path}", response_model=s.TrackOverride)
def get_override(track_id: str, session: DbSession) -> s.TrackOverride:
    return _out(session, track_id)


async def _artist_ids(ids: list[str]) -> list[str]:
    """YT channel ids (`UC…`) as given; `spotify:<id>` (Spotify-first search) -> the YT artist id;
    anything else must be an artist some user saved. Order kept, duplicates dropped."""
    out: list[str] = []
    other: list[str] = []
    for raw in ids:
        bid = raw.strip()
        if bid.startswith(spc.PREFIX) and spc.parse_id(bid):
            yt_id = await ss.youtube_artist_id(bid)
            if not yt_id:
                raise ApiError(422, f"no YouTube Music artist for {bid}")
            bid = yt_id
        elif not _CHANNEL_ID.fullmatch(bid):
            other.append(bid)
        if bid not in out:
            out.append(bid)
    if other:
        def saved() -> set[str]:
            with Session(get_engine()) as session:
                return set(session.exec(select(SavedArtist.browse_id).where(SavedArtist.browse_id.in_(other))).all())  # type: ignore[attr-defined]
        missing = set(other) - await run_db(saved)
        if missing:
            raise ApiError(422, f"not an artist id: {', '.join(sorted(missing))}")
    return out


async def _parsed(body: s.TrackOverrideBody) -> tuple[set[str], list[str] | None, str | None]:
    """Fields sent, resolved artist ids, and the artwork URL in served form (422 when invalid)."""
    sent = body.model_fields_set
    artist_ids = await _artist_ids(body.artist_ids) if "artist_ids" in sent and body.artist_ids is not None else None
    artwork = None
    if "artwork_url" in sent and body.artwork_url:
        try:
            artwork = art.served(body.artwork_url)
        except art.InvalidArtwork as exc:
            raise ApiError(422, str(exc)) from exc
    return sent, artist_ids, artwork


def _write_fields(session: Session, track_id: str, body: s.TrackOverrideBody, sent: set[str],
                  artist_ids: list[str] | None, artwork: str | None, user_id: int | None) -> str | None:
    """Apply the sent fields to the track's override row (deleted once every field is empty).
    Returns the artwork URL it had, for upload cleanup after the commit."""
    existing = session.get(TrackOverride, track_id)
    row = existing or TrackOverride(track_id=track_id)
    old_art = row.artwork_url
    for name in _TEXT:
        if name in sent:
            value = (getattr(body, name) or "").strip()
            setattr(row, name, value or None)
    if "album_id" in sent and (row.album_id or "").startswith(overrides.CUSTOM_PREFIX):
        row.album_id = None  # a custom album is the album name alone: its id is derived
    if "artist_ids" in sent:
        row.artist_ids = json.dumps(artist_ids) if artist_ids is not None else None
    if "explicit" in sent:
        row.explicit = body.explicit
    if "track_number" in sent:
        row.track_number = body.track_number
    if "artwork_url" in sent:
        row.artwork_url = artwork
    if row.artist_ids not in (None, "[]") and row.artist is None:
        raise ApiError(422, "artist is required when linking artists")
    if all(getattr(row, f) is None for f in _FIELDS):
        if existing is not None:
            session.delete(row)
    else:
        row.updated_by, row.updated_at = user_id, utcnow()
        row.created_at = row.created_at or row.updated_at
        session.add(row)
    return old_art


@router.put("/{track_id:path}", response_model=s.TrackOverride)
async def put_override(track_id: str, body: s.TrackOverrideBody, user: CurrentUser) -> s.TrackOverride:
    if body.track is not None and body.track.id != track_id:
        raise ApiError(422, "track.id does not match the path")
    sent, artist_ids, artwork = await _parsed(body)

    def write() -> s.TrackOverride:
        with Session(get_engine()) as session:
            if session.get(TrackRow, track_id) is None:
                if body.track is None:
                    raise ApiError(404, "unknown track: send it as `track`")
                upsert_track(session, body.track)  # the original, kept for a reset
            before = _served_album_ids(session)
            replaced = _write_fields(session, track_id, body, sent, artist_ids, artwork, user.id)
            session.commit()
            overrides.reload(session)
            for url in [replaced, *_move_album_ids(session, before, _served_album_ids(session))]:
                _drop_unused_upload(session, url)
            overrides.reload(session)
            return _out(session, track_id)

    return await run_db(write)


@router.patch("", response_model=list[s.TrackOverride])
async def bulk_update(body: s.TrackOverrideBulkBody, user: CurrentUser) -> list[s.TrackOverride]:
    """The same partial change on every listed stored track, in one transaction ("Rename album for
    all N songs"). A custom album renamed for all its songs keeps its artwork override and its
    saved-album entries under the new id."""
    if body.track is not None:
        raise ApiError(422, "`track` is not accepted in a bulk update")
    sent, artist_ids, artwork = await _parsed(body)
    sent = sent - {"track_ids"}
    ids = list(dict.fromkeys(body.track_ids))

    def write() -> list[s.TrackOverride]:
        with Session(get_engine()) as session:
            stored = load_tracks(session, ids, raw=True)
            missing = [i for i in ids if i not in stored]
            if missing:
                raise ApiError(404, f"unknown track: {missing[0]}")
            before = _served_album_ids(session)
            replaced = {_write_fields(session, i, body, sent, artist_ids, artwork, user.id) for i in ids}
            session.commit()
            overrides.reload(session)
            replaced |= set(_move_album_ids(session, before, _served_album_ids(session)))
            for url in replaced:
                _drop_unused_upload(session, url)
            overrides.reload(session)
            return [_out(session, i) for i in ids]

    return await run_db(write)


def _served_album_ids(session: Session) -> dict[str, str]:
    """track id -> served custom album id, for every track in a custom album."""
    groups = custom_albums.groups(session)
    return {t.id: g.id for g in groups for t in g.tracks}


def _move_album_ids(session: Session, before: dict[str, str], after: dict[str, str]) -> list[str | None]:
    """A custom album whose songs all moved to one new custom id takes its artwork override and
    saved-album entries along (an artwork override the new id already has wins). Returns the
    artwork URLs of dropped album overrides, for upload cleanup."""
    dropped: list[str | None] = []
    members: dict[str, set[str]] = {}
    for tid, aid in before.items():
        members.setdefault(aid, set()).add(tid)
    still = set(after.values())
    for old, tids in members.items():
        new = {after.get(t) for t in tids}
        if old in still or len(new) != 1 or None in new:
            continue
        target = new.pop()
        assert target is not None
        row = session.get(AlbumOverride, old)
        if row is not None:
            if session.get(AlbumOverride, target) is None:
                session.add(AlbumOverride(album_id=target, artwork_url=row.artwork_url,
                                          original_artwork_url=row.original_artwork_url,
                                          updated_by=row.updated_by, updated_at=row.updated_at))
            else:
                dropped.append(row.artwork_url)
            session.delete(row)
        page = custom_albums.find(session, target)
        for saved in session.exec(select(SavedAlbum).where(SavedAlbum.browse_id == old)).all():
            data = s.AlbumSummary.model_validate_json(saved.data)
            data = data.model_copy(update={"browse_id": target, "title": page.title if page else data.title})
            session.delete(saved)
            if session.get(SavedAlbum, (saved.user_id, target)) is None:
                session.add(SavedAlbum(user_id=saved.user_id, browse_id=target, data=data.model_dump_json(by_alias=True),
                                       created_at=saved.created_at))
    session.commit()
    return dropped


@router.delete("/{track_id:path}", response_model=s.TrackOverride)
def delete_override(track_id: str, session: DbSession) -> s.TrackOverride:
    row = session.get(TrackOverride, track_id)
    if row is not None:
        old = row.artwork_url
        session.delete(row)
        session.commit()
        _drop_unused_upload(session, old)
        overrides.reload(session)
    return _out(session, track_id)
