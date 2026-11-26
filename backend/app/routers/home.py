"""Home page data: new releases from your top artists (Spotify, background refresh), songs and
artists picked for you (YouTube Music radio, background refresh), albums / artists you have not
played for a while and albums / artists to dive into (DB only).

`/new-releases` and `/for-you` never wait on the network: a stale or missing per-user result
starts one background refresh (`refresh_new_releases`, `refresh_for_you`) and the request returns
what it has with `pending: true`. Results live in `ExternalCache` (`home:new-releases:<user id>`,
`home:for-you:<user id>`).
"""
from __future__ import annotations

import asyncio
import json
import logging
import math
import random
import re
import time
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends
from sqlmodel import Session, col, select

from .. import catalog_merge, external_cache, genres, lastfm, song_genres
from .. import genre_taxonomy as tx
from .. import schemas as s
from .. import spotify_catalog as spc
from .. import spotify_match as sm
from .. import stats_agg as sa
from .. import youtube_service as yt
from ..auth import CurrentUser, current_user
from ..db import get_engine, run_db
from ..models import ExternalCache, Like
from ..titles import primary_artist
from ..tracks_repo import RESOLVE_PREFIXES, iso, parse_track
from .stats import Period, _context, _metas, _per_track, period

log = logging.getLogger("bootleg.home")

router = APIRouter(prefix="/api/home", dependencies=[Depends(current_user)])

ARTISTS = 10  # top artists checked for new releases
RECENT_DAYS = 90
MAX_RELEASES = 24
FRESH_COMPLETE = timedelta(hours=6)
FRESH_PARTIAL = timedelta(minutes=30)
STALE_DAYS = 60
MIN_ALBUM_STREAMS = 6
MIN_ARTIST_STREAMS = 10
REDISCOVER_LIMIT = 12

FAIL_COOLDOWN = 600.0  # seconds after a refresh where every artist failed (Spotify down or rate limited)

_tasks: dict[int, asyncio.Task[None]] = {}
_failed_at: dict[int, float] = {}  # user id -> monotonic time of the last refresh that found nothing


def _key(user_id: int) -> str:
    return f"home:new-releases:{user_id}"


def _utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _read(user_id: int) -> tuple[dict, datetime] | None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, _key(user_id))
        return (json.loads(row.value_json), _utc(row.fetched_at)) if row else None


def _top_artists(user_id: int) -> list[tuple[str, str | None]]:
    """(name, YT artist id) of the most streamed artists in the last 90 days, topped up from all time."""
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, period(days=RECENT_DAYS, from_=None, to=None, tz=0))
    every = sa.roll_up(ctx.ident, ctx.metas, ctx.all_time).artists
    out: dict[str, tuple[str, str | None]] = {}
    for roll in (ctx.roll.artists, every):
        for key, _acc in sa.ranked(roll, "streams", lambda k: ctx.ident.artists[k].name.lower()):
            a = ctx.ident.artists[key]
            if a.name.strip() and key not in out and len(out) < ARTISTS:
                out[key] = (a.name, a.artist_id)
    return list(out.values())


async def refresh_new_releases(user_id: int) -> None:
    """Look up the user's top artists' recent Spotify releases and cache the merged list."""
    artists = await run_db(_top_artists, user_id)
    today = datetime.now(timezone.utc).date()
    oldest = today - timedelta(days=RECENT_DAYS)
    items: list[dict] = []
    seen: set[str] = set()
    complete, ok = True, 0
    for name, yt_id in artists:
        try:
            ids = await spc.artist_candidates(name)
            rows = await spc.artist_recent(ids[0]) if ids else []
        except spc.SpotifyError as exc:
            log.info("new releases: %s skipped: %s", name, exc)
            complete = False
            if "paused" in str(exc):
                break
            continue
        ok += 1
        mine: list[dict] = []
        # Albums and EPs first: a single that shares the album's title is dropped, not the album.
        for r in sorted(rows, key=lambda r: r.get("kind") == "single"):
            try:
                day = datetime.strptime(r["date"], "%Y-%m-%d").date()
            except ValueError:
                continue
            if not oldest <= day <= today or r["id"] in seen or any(catalog_merge.same_album(r["title"], m["title"]) for m in mine):
                continue
            seen.add(r["id"])
            item = s.NewRelease(
                browse_id=r["id"], title=r["title"], artist=r["artist"], artist_id=yt_id, release_date=r["date"],
                kind=r["kind"], track_count=r["trackCount"], artwork_url=s.proxy_url(r.get("art")),
            ).model_dump(by_alias=True)
            mine.append(item)
        items += mine
    if artists and ok == 0:
        _failed_at[user_id] = time.monotonic()  # polls stop retrying until the cooldown ends
        return
    _failed_at.pop(user_id, None)
    items.sort(key=lambda i: i["title"])
    items.sort(key=lambda i: i["releaseDate"], reverse=True)
    items = items[:MAX_RELEASES]
    rows_out: dict[str, object] = {_key(user_id): {"items": items, "complete": complete}}
    for i in items:
        if i["artistId"]:
            rows_out[f"catartist:{i['browseId']}"] = {"v": i["artistId"]}
    await run_db(external_cache.write_many, rows_out)


def _start_refresh(user_id: int) -> None:
    task = _tasks.get(user_id)
    if task is not None and not task.done():
        return

    async def job() -> None:
        try:
            await refresh_new_releases(user_id)
        except Exception:  # noqa: BLE001 - a background job must not die loudly
            log.exception("new releases refresh failed")
        finally:
            _tasks.pop(user_id, None)

    _tasks[user_id] = asyncio.create_task(job())


@router.get("/new-releases", response_model=s.HomeNewReleases)
async def new_releases(user: CurrentUser) -> s.HomeNewReleases:
    if not spc.enabled():
        return s.HomeNewReleases(items=[], pending=False, updated_at=None)
    hit = await run_db(_read, user.id)
    items = [s.NewRelease.model_validate(i) for i in hit[0]["items"]] if hit else []
    updated = iso(hit[1]) if hit else None
    if hit:
        ttl = FRESH_COMPLETE if hit[0].get("complete") else FRESH_PARTIAL
        if datetime.now(timezone.utc) - hit[1] <= ttl:
            return s.HomeNewReleases(items=items, pending=False, updated_at=updated)
    failed = _failed_at.get(user.id)
    if failed is not None and time.monotonic() - failed < FAIL_COOLDOWN:
        return s.HomeNewReleases(items=items, pending=False, updated_at=updated)
    _start_refresh(user.id)
    return s.HomeNewReleases(items=items, pending=True, updated_at=updated)


def _rediscover(user_id: int) -> s.HomeRediscover:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, period(days=0, from_=None, to=None, tz=0))
    cutoff = datetime.now(timezone.utc) - timedelta(days=STALE_DAYS)

    def old(acc: sa.Acc) -> bool:
        return bool(acc.last) and _utc(datetime.fromisoformat(acc.last)) < cutoff

    albums = [
        s.RediscoverAlbum(
            key=k, title=a.title, artist=ctx.ident.artists[a.artist_key].name, album_id=a.album_id,
            artwork_url=a.artwork_url, streams=acc.streams, last_played_at=iso(datetime.fromisoformat(acc.last)))
        for k, acc in sa.ranked(ctx.roll.albums, "streams", lambda k: ctx.ident.albums[k].title.lower())
        if acc.streams >= MIN_ALBUM_STREAMS and old(acc) and (a := ctx.ident.albums[k]).album_id
    ][:REDISCOVER_LIMIT]
    artists = [
        s.RediscoverArtist(
            key=k, name=a.name, artist_id=a.artist_id, artwork_url=a.artwork_url, streams=acc.streams,
            last_played_at=iso(datetime.fromisoformat(acc.last)))
        for k, acc in sa.ranked(ctx.roll.artists, "streams", lambda k: ctx.ident.artists[k].name.lower())
        if acc.streams >= MIN_ARTIST_STREAMS and old(acc) and (a := ctx.ident.artists[k]).artist_id
    ][:REDISCOVER_LIMIT]
    return s.HomeRediscover(albums=albums, artists=artists)


@router.get("/rediscover", response_model=s.HomeRediscover)
async def rediscover(user: CurrentUser) -> s.HomeRediscover:
    return await run_db(_rediscover, user.id)


# ---------------------------------------------------------------- for you

FY_SEEDS = 8  # songs whose YouTube Music radio is read, at most one per artist
FY_SEED_SCAN = 80  # songs looked at to find FY_SEEDS with a playable YouTube id
FY_RELATED = 25  # radio tracks per seed
FY_CONCURRENCY = 3
FY_POOL = 100  # candidates cached
FY_POOL_PER_ARTIST = 3
FY_TRACKS = 30  # returned per request
FY_PER_ARTIST = 2
FY_ARTISTS = 12
FY_ARTIST_POOL = 40
FY_GENRES = 5  # genre mixes, the user's top genres first
FY_GENRE_SEEDS = 4  # seed songs per genre mix, one per artist
FY_GENRE_MIN_SEEDS = 2  # a genre with fewer usable seeds gets no mix
FY_GENRE_POOL = 60  # candidates cached per genre mix
FY_MIX_MIN = 10  # a genre mix with fewer tracks after read-time filtering is left out
FY_ALBUMS = 8
FY_ALBUM_POOL = 24  # albums cached
FY_ALBUM_FILL = 6  # 1-song albums only fill the list up to this many
FY_FRESH = timedelta(hours=12)
FY_FRESH_PARTIAL = timedelta(minutes=30)  # some seeds failed
FY_FRESH_EMPTY = timedelta(hours=1)  # no usable seed yet: new plays may give one soon
# Radio tracks that are another take of a song, not a song to recommend.
FY_JUNK_LABELS = {"live", "remix", "sped_up", "slowed", "fan_made", "leak", "mixtape"}
FY_FILLER = re.compile(r"\b(interlude|skit|intro|outro|bonus)\b", re.I)  # album filler, not a pick
# For You and the genre mixes blend songs the user knows (familiar) with popular songs they have not
# played (explore) from the same and related artists; New for You is unplayed songs only.
# 4: genre mixes from song-level genres (same shape as 3; 3 still seeds the week's New for You / Release Radar)
FY_VERSION = 4  # cache shape: blends built at refresh time (2: no weekly / repeat / radar mixes yet)
FY_READABLE = (2, 3, 4)  # blend-shaped caches the view still reads (an older one is served until its refresh)
FY_PREV = (3, 4)  # caches whose weekly lists a refresh keeps
FY_GENRE_PLANS = FY_GENRES + 2  # genres planned (a planned one can still be skipped when its songs are taken)
FY_GENRE_JACCARD = 0.5  # a genre whose top familiar artists overlap a picked genre's more than this is skipped
FY_GENRE_USED_MAX = 0.6  # ... and one with more than this share of its familiar songs in earlier genre mixes
FY_GENRE_QUEUE = 40  # unknown related / radio artists queued for a genre lookup per refresh
FY_TAG_QUEUE = 300  # untagged explore candidates queued for Last.fm tags per refresh
FY_NEW_RESERVE = 40  # New for You songs (the week's list) kept out of the blends
OR_DAYS = 30  # On Repeat: songs played most in this many days
OR_MIN_STREAMS = 2
OR_SIZE = 30
OR_PER_ARTIST = 3
OR_MIN = 10
RW_FROM_DAYS = 730  # Repeat Rewind: songs played at least RW_MIN_STREAMS times 24 to 6 months ago ...
RW_TO_DAYS = 180
RW_MIN_STREAMS = 5
RW_RECENT_DAYS = 90  # ... and at most RW_RECENT_MAX times in the last 90 days
RW_RECENT_MAX = 1
RW_SIZE = 30
RW_PER_ARTIST = 3
RW_MIN = 10
RR_DAYS = 14  # Release Radar: songs released this many days back at most
RR_SIZE = 30
RR_PER_ARTIST = 3
RR_ALBUM_TRACKS = 2  # first songs taken from an album (singles and EPs: up to RR_PER_ARTIST)
RR_LOOKUPS = 16  # releases whose track list is read per refresh (Spotify, cached 30 days)
RR_MIN = 5
FY_BLEND = 30  # For You songs
FY_GENRE_BLEND = 25  # genre mix songs
FY_BLEND_PER_ARTIST = 3  # per artist in one blend, familiar and explore together
FY_GENRE_MIN_FAMILIAR = 5  # a genre with fewer familiar songs (or one artist only) gets no mix
FY_ROTATE = True  # familiar songs sampled by weight with a per-day seed, so blends change day to day
FY_ROTATE_SHARPNESS = 1.5
FY_EXPLORE_ARTISTS = 8  # a blend's artists whose top songs and related artists are read
FY_RELATED_PER_ARTIST = 2  # related artists added per blend artist
FY_ARTIST_SONGS = 3  # top songs looked at per artist
FY_ARTIST_FETCH = 12  # artist lookups (2 YouTube calls each) per refresh; the rest come in later refreshes
FY_ARTIST_TTL = timedelta(days=7)
FY_FETCH_SECONDS = 10.0
FY_MAX_SECONDS = 600  # longer artist "top songs" are medleys or live shows

_fy_tasks: dict[int, asyncio.Task[None]] = {}
_fy_failed_at: dict[int, float] = {}  # user id -> monotonic time of the last refresh where every seed failed


def _fy_key(user_id: int) -> str:
    return f"home:for-you:{user_id}"


def _read_key(key: str) -> tuple[dict, datetime] | None:
    with Session(get_engine()) as session:
        row = session.get(ExternalCache, key)
        return (json.loads(row.value_json), _utc(row.fetched_at)) if row else None


def _name_key(name: str | None) -> str:
    return sa.key_of(primary_artist(name or ""))


@dataclass
class _Mine:
    """What the user already knows, keyed like Stats: song keys and artist keys of every played or
    liked track, plus the normalized name of every credited artist on them."""

    ident: sa.Identity
    metas: dict[str, sa.Meta]
    likes: list[str]  # liked track ids, newest first
    songs: set[str]
    artists: set[str]
    names: set[str]
    by_name: dict[str, str]  # normalized primary artist name -> artist key
    played_songs: set[str]  # song keys with at least one stream
    played_albums: set[str]  # album keys / album ids and "<album name key>|<artist key>" of streamed tracks

    def album_played(self, album: str | None, album_id: str | None, artist: str, artist_id: str | None) -> bool:
        if album_id and album_id in self.played_albums:
            return True
        name = sa.key_of(sa.strip_edition(album or ""))
        return bool(name) and f"{name}|{self.artist_key(artist, artist_id)}" in self.played_albums

    def artist_key(self, artist: str, artist_id: str | None) -> str:
        """The Stats artist key a track outside the user's library would get."""
        if artist_id and artist_id in self.ident.artists:
            return artist_id
        name = _name_key(artist)
        return self.by_name.get(name) or artist_id or f"name:{sa.norm(primary_artist(artist)) or name}"

    def song_key(self, t: s.Track) -> str:
        return f"{self.artist_key(t.artist, t.artist_id)}|{sa.song_title(t.title)}"

    def knows_artist(self, name: str, artist_id: str | None) -> bool:
        return self.artist_key(name, artist_id) in self.artists or _name_key(name) in self.names


def _mine(session: Session, user_id: int) -> _Mine:
    all_time = _per_track(session, user_id, period(days=0, from_=None, to=None, tz=0))
    likes = list(session.exec(
        select(Like.track_id).where(Like.user_id == user_id).order_by(col(Like.created_at).desc())).all())
    metas = _metas(session, list(set(all_time) | set(likes)))
    # Liked-only tracks weigh 0, so they never pick an artist's name or id (as in taste.build).
    ident = sa.build_identity(metas.values(), {tid: all_time[tid].streams if tid in all_time else 0 for tid in metas})
    songs: set[str] = set()
    artists: set[str] = set()
    names: set[str] = set()
    by_name: dict[str, str] = {}
    played_songs: set[str] = set()
    played_albums: set[str] = set()
    for tid, m in metas.items():
        if tid not in ident.artist_of:
            continue
        songs.add(ident.song_of[tid])
        artists.add(ident.artist_of[tid])
        by_name.setdefault(_name_key(m.artist), ident.artist_of[tid])
        names.update(sa.key_of(primary_artist(a)) for a in [m.artist, *sm.split_artists(m.artist)] if a)
        if tid in all_time and all_time[tid].streams:
            played_songs.add(ident.song_of[tid])
            if tid in ident.album_of:
                played_albums.add(ident.album_of[tid])
            if m.album_id:
                played_albums.add(m.album_id)
            if name := sa.key_of(sa.strip_edition(m.album or "")):
                played_albums.add(f"{name}|{ident.artist_of[tid]}")
    return _Mine(ident, metas, likes, songs, artists, names, by_name, played_songs, played_albums)


def _yt_video(track: s.Track | None) -> str | None:
    if track is None or track.source not in ("ytmusic", "youtube"):
        return None
    vid = track.video_id
    return vid if vid and not vid.startswith(RESOLVE_PREFIXES) and len(vid) == 11 else None


def _cached_import_video(track_id: str, track: s.Track | None) -> str | None:
    """The YouTube id a `spotify:` track resolves to, from the cached resolve answer only (the row
    is built as `spotify_enrich._yt_row` builds it). None when nothing is cached."""
    from . import imports  # late: that router imports most of the app

    if not track_id.startswith("spotify:"):
        return None
    row = None
    if (sp_id := spc.parse_id(track_id)) and (hit := external_cache.read_cache(f"spcat:track:{sp_id}", spc.TRACK_TTL)):
        row = imports._row_from_catalog(hit["v"]) if hit.get("v") else None
    if row is None and track is not None and track.source == "spotify":
        row = sm.CsvRow(track.title, track.artist, track.album, None)
    if row is None:
        return None
    cached = external_cache.read_cache(sm.cache_key(row, "full"), imports.CACHE_TTL)
    if not cached or not cached.get("match"):
        return None
    try:
        result = imports.MatchResult(
            s.Track.model_validate(cached["match"]), cached["confidence"],
            [s.Track.model_validate(t) for t in cached.get("alternatives") or []])
    except Exception:  # noqa: BLE001 - an unreadable cache row is a miss
        return None
    return _yt_video(imports.pick_match(row, result))


def _slug(genre: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", genre.lower()).strip("-")


def _fits(genre: str, sg: song_genres.SongGenres | None) -> bool:
    """A song fits a genre mix by its song-level genres (`song_genres.fits`): a track-level genre
    that is the mix's genre or narrower, or (top-level mixes only) its artist's top-level genre."""
    return song_genres.fits(genre, sg)


def _artist_may_fit(genre: str, artist_genres: list[str] | None) -> bool:
    """A related artist worth reading for a genre mix: one of its cached (MusicBrainz) genres is in
    the mix's top-level genre. Its songs are still checked one by one (`_fits`). Unknown: no."""
    want = tx.root(genre)
    return any((g := tx.canonical(a)) and tx.root(g) == want for a in artist_genres or [])


def _pair(t: s.Track) -> tuple[str, str]:
    """(artist, title) a track's song genres are looked up by."""
    return t.artist or "", t.title or ""


def _song_genres_of(tracks: list[s.Track]) -> dict[str, song_genres.SongGenres | None]:
    """Cached song genres by `lastfm.song_key` (DB only)."""
    return song_genres.cached_many(list(dict.fromkeys(_pair(t) for t in tracks)))


def _genre_ranking(fams: list[_Fam], smap: dict[str, song_genres.SongGenres | None]) -> list[str]:
    """The user's genres, best first: each familiar song adds its score (plays, recent plays twice,
    likes) times the weight of each genre it counts for (`song_genres.counted`)."""
    score: defaultdict[str, float] = defaultdict(float)
    for f in fams:
        for g, w in song_genres.counted(smap.get(f.song)):
            score[g] += f.score * w
    return [g for g, _v in sorted(score.items(), key=lambda kv: (-kv[1], kv[0]))]


def _unique_genres(genre_names: list[str] | None) -> list[str]:
    wanted: list[str] = []  # one per slug
    for g in genre_names or []:
        if _slug(g) and all(_slug(g) != _slug(w) for w in wanted):
            wanted.append(g)
    return wanted


def _mine_of(user_id: int) -> _Mine:
    with Session(get_engine()) as session:
        return _mine(session, user_id)


def _seeds(user_id: int, genre_names: list[str] | None = None, mine: _Mine | None = None, limit: int = FY_GENRES
           ) -> tuple[list[tuple[str, str]], list[tuple[str, list[tuple[str, str]]]], _Mine]:
    """([(YouTube video id, artist name)], [(genre, its seeds)], what the user knows): the most streamed
    songs of the last RECENT_DAYS and the newest liked songs, alternating, at most one per artist.
    Genre seeds are the first FY_GENRE_SEEDS of those (one per artist) whose song genres fit the
    genre (`_fits`), for up to `limit` of `genre_names` (best first) with at least FY_GENRE_MIN_SEEDS
    seeds. Ids and genres come from the DB and cache only."""
    with Session(get_engine()) as session:
        mine = mine or _mine(session, user_id)
        recent = _per_track(session, user_id, period(days=RECENT_DAYS, from_=None, to=None, tz=0))
    ident = mine.ident
    tracks_of: defaultdict[str, list[str]] = defaultdict(list)
    for tid in mine.metas:
        if tid in ident.song_of:
            tracks_of[ident.song_of[tid]].append(tid)
    played: Counter[str] = Counter()
    for tid, agg in recent.items():
        if agg.streams and tid in ident.song_of:
            played[ident.song_of[tid]] += agg.streams
    top = [k for k, _n in sorted(played.items(), key=lambda kv: (-kv[1], kv[0]))]
    liked = list(dict.fromkeys(ident.song_of[t] for t in mine.likes if t in ident.song_of))
    order: list[str] = []
    for i in range(max(len(top), len(liked))):
        for k in (top[i] if i < len(top) else None, liked[i] if i < len(liked) else None):
            if k and k not in order:
                order.append(k)
    scan = order[:FY_SEED_SCAN]

    def video_of(song: str) -> str | None:
        rep = ident.song_track[song]
        for tid in [rep] + [t for t in tracks_of[song] if t != rep]:
            track = parse_track(mine.metas[tid].data)
            if video := _yt_video(track) or _cached_import_video(tid, track):
                return video
        return None

    out: list[tuple[str, str]] = []
    used: set[str] = set()
    for song in scan:
        artist = ident.artist_of[tracks_of[song][0]]
        if artist in used:
            continue
        if video := video_of(song):
            used.add(artist)
            out.append((video, ident.artists[artist].name))
            if len(out) >= FY_SEEDS:
                break

    wanted = _unique_genres(genre_names)  # top genres, one per slug
    per_genre: dict[str, list[tuple[str, str]]] = {g: [] for g in wanted}
    if wanted:
        rep: dict[str, s.Track] = {}
        for song in scan:
            t = parse_track(mine.metas[ident.song_track[song]].data)
            if t is not None:
                rep[song] = t
        hit = _song_genres_of(list(rep.values()))
        seeded: defaultdict[str, set[str]] = defaultdict(set)  # genre -> artists seeding it
        for song in scan:
            if song not in rep:
                continue
            artist = ident.artist_of[tracks_of[song][0]]
            name = ident.artists[artist].name
            sg = hit.get(lastfm.song_key(*_pair(rep[song])))
            need = [g for g in per_genre if artist not in seeded[g] and len(per_genre[g]) < FY_GENRE_SEEDS and _fits(g, sg)]
            if not need:
                continue
            video = video_of(song)
            if not video:
                continue
            for g in need:
                seeded[g].add(artist)
                per_genre[g].append((video, name))
    genre_seeds = [(g, per_genre[g]) for g in wanted if len(per_genre[g]) >= FY_GENRE_MIN_SEEDS][:limit]
    return out, genre_seeds, mine


def _is_song(t: s.Track) -> bool:
    """A YouTube Music song (not a video or an upload) in its studio version."""
    if t.source != "ytmusic" or not (t.album_id or t.album):
        return False
    return not (set(t.labels) & FY_JUNK_LABELS) and not sm.has_own_version(t.title) and not FY_FILLER.search(t.title)


async def _related(video_id: str) -> list[s.Track] | None:
    try:
        return await yt.related(video_id, FY_RELATED)
    except Exception as exc:  # noqa: BLE001 - one seed failing must not stop the others
        log.info("for you: radio of %s failed: %s", video_id, exc)
        return None


def _song_id(t: s.Track) -> str:
    """One song across ids, for candidates outside the library: artist name + song title."""
    return f"{_name_key(t.artist)}|{sa.song_title(t.title)}"


def _ranked(seeds: list[tuple[str, str]], results: dict[str, list[s.Track] | None], seed_ids: set[str],
            mine: _Mine) -> list[dict[str, Any]]:
    """Candidates from these seeds' radios: songs, not a seed, not played or liked; ranked by how many
    seeds returned them, then best position."""
    # One song can come back under several ids: merge by artist name + song title.
    pool: dict[str, dict[str, Any]] = {}
    for vid, because in seeds:
        hits: set[str] = set()
        for pos, t in enumerate(results.get(vid) or []):
            if t.video_id in seed_ids or not _is_song(t) or mine.song_key(t) in mine.songs:
                continue
            key = _song_id(t)
            if key in hits:
                continue
            hits.add(key)
            c = pool.setdefault(key, {"track": t, "seeds": 0, "pos": pos, "because": because})
            c["seeds"] += 1
            c["pos"] = min(c["pos"], pos)
    return sorted(pool.values(), key=lambda c: (-c["seeds"], c["pos"], c["track"].title.lower()))


def _capped(ranked: list[dict[str, Any]], size: int) -> list[dict[str, Any]]:
    """The cached pool of a mix: at most FY_POOL_PER_ARTIST per artist, `size` in all."""
    per_artist: Counter[str] = Counter()
    out: list[dict[str, Any]] = []
    for c in ranked:
        t: s.Track = c["track"]
        name = _name_key(t.artist)
        if per_artist[name] >= FY_POOL_PER_ARTIST:
            continue
        per_artist[name] += 1
        out.append({"track": t.model_dump(mode="json", by_alias=True), "because": c["because"]})
        if len(out) >= size:
            break
    return out


def _albums(seeds: list[tuple[str, str]], results: dict[str, list[s.Track] | None], seed_ids: set[str],
            mine: _Mine) -> list[dict[str, Any]]:
    """Albums of the radio songs the user has not streamed from, most distinct songs first, then
    most seeds; albums with 2+ songs first. Singles (the only song is the title track) are left out."""
    albums: dict[str, dict[str, Any]] = {}
    for vid, because in seeds:
        for pos, t in enumerate(results.get(vid) or []):
            if t.video_id in seed_ids or not _is_song(t) or not t.album_id or not t.album:
                continue
            a = albums.setdefault(t.album_id, {"track": t, "because": because, "songs": set(), "seeds": set(),
                                               "pos": pos, "played": False})
            a["played"] = a["played"] or mine.song_key(t) in mine.played_songs
            a["songs"].add(sa.song_title(t.title))
            a["seeds"].add(vid)
            if pos < a["pos"]:
                a.update(track=t, because=because, pos=pos)
    kept = []
    for aid, a in albums.items():
        t: s.Track = a["track"]
        if a["played"] or mine.album_played(t.album, aid, t.artist, t.artist_id):
            continue
        if a["songs"] == {sa.song_title(t.album or "")}:
            continue
        kept.append((aid, a))
    kept.sort(key=lambda kv: (len(kv[1]["songs"]) < 2, -len(kv[1]["songs"]), -len(kv[1]["seeds"]), kv[1]["pos"]))
    return [{
        "album": s.ForYouAlbum(album_id=aid, title=a["track"].album, artist=primary_artist(a["track"].artist),
                               artist_id=a["track"].artist_id, artwork_url=a["track"].artwork_url,
                               because=a["because"]).model_dump(by_alias=True),
        "songs": len(a["songs"]),
    } for aid, a in kept[:FY_ALBUM_POOL]]


@dataclass
class _Fam:
    """A song the user knows, with what blends need of it."""

    song: str  # Stats song key
    track: s.Track  # its library track
    artist: str  # Stats artist key
    name: str
    artist_id: str | None  # YouTube artist id, when known
    score: float


def _yt_artist(artist_id: str | None) -> str | None:
    return artist_id if artist_id and artist_id.startswith("UC") and len(artist_id) >= 20 else None


def _familiar(user_id: int, mine: _Mine) -> tuple[list[_Fam], dict[str, song_genres.SongGenres | None]]:
    """(songs the user played or liked, best first; their cached song genres by Stats song key).
    Score: recent streams (RECENT_DAYS) count twice, all-time streams once (both damped), a like adds.
    Album filler (intros, skits...) is left out."""
    with Session(get_engine()) as session:
        recent = _per_track(session, user_id, period(days=RECENT_DAYS, from_=None, to=None, tz=0))
        all_time = _per_track(session, user_id, period(days=0, from_=None, to=None, tz=0))
    ident = mine.ident
    rec: Counter[str] = Counter()
    every: Counter[str] = Counter()
    for agg_of, out in ((recent, rec), (all_time, every)):
        for tid, agg in agg_of.items():
            if agg.streams and tid in ident.song_of:
                out[ident.song_of[tid]] += agg.streams
    liked = {ident.song_of[t] for t in mine.likes if t in ident.song_of}
    fams: list[_Fam] = []
    for song in set(every) | liked:
        tid = ident.song_track.get(song)
        if tid is None or tid not in mine.metas or tid not in ident.artist_of:
            continue
        track = parse_track(mine.metas[tid].data)
        if track is None or FY_FILLER.search(track.title):
            continue
        key = ident.artist_of[tid]
        a = ident.artists[key]
        score = 2 * math.log1p(rec[song]) + math.log1p(every[song]) + (1.5 if song in liked else 0.0)
        fams.append(_Fam(song, track, key, a.name, _yt_artist(a.artist_id), score))
    fams.sort(key=lambda f: (-f.score, f.song))
    hit = _song_genres_of([f.track for f in fams])
    return fams, {f.song: hit.get(lastfm.song_key(*_pair(f.track))) for f in fams}


def _rotated(fams: list[_Fam], size: int, rng: random.Random) -> list[_Fam]:
    """The best ~2x`size` songs (a loose per-artist cap) in a weighted random order, the rest after:
    favourites come up most days, not every day. Unchanged when FY_ROTATE is off."""
    if not FY_ROTATE:
        return fams
    head: list[_Fam] = []
    rest: list[_Fam] = []
    per_artist: Counter[str] = Counter()
    for f in fams:
        if len(head) < 2 * size and per_artist[f.artist] < 2 * FY_BLEND_PER_ARTIST:
            per_artist[f.artist] += 1
            head.append(f)
        else:
            rest.append(f)
    top = max((f.score for f in head), default=0.0)
    # Weight e^(1.5·(score - best)): one score point apart is ~4.5x as likely to come first.
    keyed = [(rng.random() ** (1.0 / math.exp(FY_ROTATE_SHARPNESS * (f.score - top))), f) for f in head]
    keyed.sort(key=lambda kv: -kv[0])
    return [f for _k, f in keyed] + rest


def _explore_artists(fams: list[_Fam]) -> list[str]:
    """The first FY_EXPLORE_ARTISTS distinct YouTube artist ids in a blend's familiar order."""
    return list(dict.fromkeys(f.artist_id for f in fams if f.artist_id))[:FY_EXPLORE_ARTISTS]


def _artist_blocking(browse_id: str) -> dict[str, Any]:
    """`get_artist` (related artists) and its Songs playlist (top songs with durations; the page
    shelf, which has none, when that call fails)."""
    raw = yt._get_artist(yt._ytmusic(), browse_id)
    block = raw.get("songs") or {}
    try:
        items = [i for i in yt._artist_songs_blocking(block.get("browseId")) if i.get("videoId")]
    except Exception as exc:  # noqa: BLE001 - the shelf stands in
        log.info("for you: songs of %s failed: %s", browse_id, exc)
        items = []
    items = items or block.get("results") or []
    songs = [t.model_dump(mode="json", by_alias=True) for t in (yt.track_from_ytm(i, is_song=True) for i in items) if t]
    related = [{"browseId": a.browse_id, "name": a.name} for a in yt.related_artists(raw)]
    return {"songs": songs, "related": related}


async def _fetch_artist(browse_id: str) -> dict[str, Any] | None:
    """The only artist network call of a refresh (tests replace it)."""
    try:
        return await asyncio.wait_for(yt._call("Artist lookup failed", _artist_blocking, browse_id), FY_FETCH_SECONDS)
    except Exception as exc:  # noqa: BLE001 - one artist failing must not stop the refresh
        log.info("for you: artist %s failed: %s", browse_id, exc)
        return None


def _artist_key_fy(browse_id: str) -> str:
    return f"home:artist:{browse_id}"


def _artists_cached(ids: list[str]) -> dict[str, dict[str, Any]]:
    """Per YouTube artist id: {"songs": top songs, "related": [(id, name)] or None when unknown}, from
    this module's artist cache and the stored artist page (its longer top songs list wins)."""
    from .catalog import STORE_MAX_AGE, store_key  # late: the catalog router imports much of the app

    out: dict[str, dict[str, Any]] = {}
    for aid in ids:
        songs: list[s.Track] = []
        related: list[tuple[str, str]] | None = None
        hit = external_cache.read_cache(_artist_key_fy(aid), FY_ARTIST_TTL)
        if hit:
            songs = [s.Track.model_validate(t) for t in hit.get("songs") or []]
            related = [(r["browseId"], r["name"]) for r in hit.get("related") or []]
        page = external_cache.read_cache(store_key(aid), STORE_MAX_AGE)
        if page:
            try:
                p = s.ArtistPage.model_validate(page)
            except Exception:  # noqa: BLE001 - an unreadable stored page is a miss
                p = None
            if p is not None:
                songs = p.top_songs or songs
                if p.related and related is None:
                    related = [(r.browse_id, r.name) for r in p.related]
        out[aid] = {"songs": songs, "related": related}
    return out


async def _load_artists(ids: list[str], need_related: bool, budget: list[int]) -> dict[str, dict[str, Any]]:
    """`_artists_cached`, with up to budget[0] misses looked up (FY_CONCURRENCY at a time) and cached."""
    info = await run_db(_artists_cached, ids)
    missing = [a for a in ids if not info[a]["songs"] or (need_related and info[a]["related"] is None)][:max(budget[0], 0)]
    budget[0] -= len(missing)
    slots = asyncio.Semaphore(FY_CONCURRENCY)

    async def one(aid: str) -> dict[str, Any] | None:
        async with slots:
            return await _fetch_artist(aid)

    rows: dict[str, object] = {}
    for aid, got in zip(missing, await asyncio.gather(*(one(a) for a in missing))):
        if got is None:
            continue
        rows[_artist_key_fy(aid)] = got
        if not info[aid]["songs"]:
            info[aid]["songs"] = [s.Track.model_validate(t) for t in got.get("songs") or []]
        info[aid]["related"] = [(r["browseId"], r["name"]) for r in got.get("related") or []]
    await run_db(external_cache.write_many, rows)
    return info


def _related_for(artists: list[str], info: dict[str, dict[str, Any]], genre: str | None,
                 gmap: dict[str, list[str] | None]) -> dict[str, list[str]]:
    """Per blend artist, up to FY_RELATED_PER_ARTIST related artists not already in the blend. A genre
    blend takes only related artists whose cached genres are in its top-level genre (`_artist_may_fit`);
    unknown ones are left out."""
    taken = set(artists)
    out: dict[str, list[str]] = {}
    for aid in artists:
        rel = info.get(aid, {}).get("related") or []
        if genre is None:
            order = [r for r, _n in rel]
        else:
            order = [r for r, n in rel if _artist_may_fit(genre, gmap.get(sa.norm(n)))]
        mine_: list[str] = []
        for r in order:
            if r not in taken and len(mine_) < FY_RELATED_PER_ARTIST:
                taken.add(r)
                mine_.append(r)
        out[aid] = mine_
    return out


def _explore(artists: list[str], related: dict[str, list[str]], info: dict[str, dict[str, Any]],
             radio: list[dict[str, Any]], mine: _Mine, used: set[str], names: dict[str, str],
             keep: Any = None) -> list[s.Track]:
    """Unplayed popular songs for a blend: top songs of its artists and their related artists, round
    robin (each artist's best first), two of those to one radio pick. Songs only (no live takes,
    videos or filler), not known to the user, not in an earlier blend. An artist's top songs count
    only where that artist is the main credit (a guest verse on someone else's hit is left out).
    `keep` (a genre blend's song fit) filters every song."""

    def own(t: s.Track, aid: str) -> bool:
        if t.duration and t.duration > FY_MAX_SECONDS:  # a medley or a whole show, not a song
            return False
        return t.artist_id == aid or (aid in names and _name_key(t.artist) == _name_key(names[aid]))

    lists: list[list[s.Track]] = []
    for aid in artists:
        for a in [aid, *related.get(aid, [])]:
            lists.append([t for t in (info.get(a, {}).get("songs") or []) if _is_song(t) and own(t, a)
                          and mine.song_key(t) not in mine.songs][:FY_ARTIST_SONGS])
    tops = [lst[i] for i in range(FY_ARTIST_SONGS) for lst in lists if i < len(lst)]
    radio_tracks = [c["track"] for c in radio]
    merged: list[s.Track] = []
    ti = ri = 0
    while ti < len(tops) or ri < len(radio_tracks):
        for _ in range(2):
            if ti < len(tops):
                merged.append(tops[ti])
                ti += 1
        if ri < len(radio_tracks):
            merged.append(radio_tracks[ri])
            ri += 1
    out: list[s.Track] = []
    seen: set[str] = set()
    for t in merged:
        key = _song_id(t)
        if key in seen or key in used or mine.song_key(t) in mine.songs or (keep is not None and not keep(t)):
            continue
        seen.add(key)
        out.append(t)
    return out


def _blend(familiar: list[_Fam], explore: list[s.Track], size: int, mine: _Mine) -> list[dict[str, Any]]:
    """Familiar and explore songs alternating (familiar first; one side running out, the other fills),
    at most FY_BLEND_PER_ARTIST per artist. Entries: {"track", "tag": "familiar" | "explore"}."""
    per_artist: Counter[str] = Counter()
    seen: set[str] = set()
    sides = {"familiar": iter(familiar), "explore": iter(explore)}

    def take(tag: str) -> dict[str, Any] | None:
        for x in sides[tag]:
            if isinstance(x, _Fam):
                t, artist, song = x.track, x.artist, x.song
            else:
                t, artist, song = x, mine.artist_key(x.artist, x.artist_id), mine.song_key(x)
            if song in seen or per_artist[artist] >= FY_BLEND_PER_ARTIST:
                continue
            seen.add(song)
            per_artist[artist] += 1
            return {"track": t.model_dump(mode="json", by_alias=True), "tag": tag}
        return None

    out: list[dict[str, Any]] = []
    want = "familiar"
    while len(out) < size:
        other = "explore" if want == "familiar" else "familiar"
        entry = take(want) or take(other)
        if entry is None:
            break
        out.append(entry)
        want = "explore" if entry["tag"] == "familiar" else "familiar"
    return out


def _spread(entries: list[dict[str, Any]], key: Any, first: str | None = None) -> list[dict[str, Any]]:
    """Mix entries reordered so one artist never plays twice in a row and an artist's songs sit about
    evenly apart (at least max(2, n / their count / 2) slots), familiar / explore alternating where
    that allows. Starts with the entry whose track id is `first` (else the first familiar one). An
    order that already satisfies this is kept as is; where spacing cannot work, nothing is dropped."""
    n = len(entries)
    if n < 3:
        return entries
    arts = [key(e) for e in entries]
    count = Counter(arts)

    def gap(a: str) -> int:
        return max(2, int(n / count[a] / 2))

    start = next((i for i, e in enumerate(entries) if first is not None and e["track"]["id"] == first), None)
    if start is None:
        start = next((i for i, e in enumerate(entries) if e.get("tag") == "familiar"), 0)
    last: dict[str, int] = {}
    for p, a in enumerate(arts):
        if a in last and p - last[a] < gap(a):
            break
        last[a] = p
    else:
        if start == 0:
            return entries
    remaining = [i for i in range(n) if i != start]
    out = [start]
    last = {arts[start]: 0}
    while remaining:
        pos, prev = len(out), arts[out[-1]]
        want = "explore" if entries[out[-1]].get("tag") == "familiar" else "familiar"
        cands = [i for i in remaining if arts[i] != prev] or remaining
        heavy, c = Counter(arts[i] for i in remaining).most_common(1)[0]
        if heavy != prev and 2 * c > len(remaining):  # it must go now or end up back to back
            cands = [i for i in cands if arts[i] == heavy]
        ready = [i for i in cands if pos - last.get(arts[i], -n) >= gap(arts[i])] or cands
        i = min(ready, key=lambda i: (entries[i].get("tag") != want, i))
        out.append(i)
        remaining.remove(i)
        last[arts[i]] = pos
    return [entries[i] for i in out]


def _pick_genres(genre_names: list[str], fams: list[_Fam], smap: dict[str, song_genres.SongGenres | None]
                 ) -> list[tuple[str, list[_Fam]]]:
    """Up to FY_GENRE_PLANS of the user's genres (best first) with their familiar songs (score order):
    FY_GENRE_MIN_FAMILIAR songs and 2 artists at least, and distinct: a genre is skipped when its top
    familiar artists (of its best 2 x FY_GENRE_BLEND songs) overlap an already picked genre's by
    Jaccard > FY_GENRE_JACCARD, or when more than FY_GENRE_USED_MAX of its best FY_GENRE_BLEND songs
    are among the picked genres' best FY_GENRE_BLEND songs (a narrower genre of a picked one)."""
    picked: list[tuple[str, list[_Fam], set[str]]] = []
    heads: set[str] = set()  # best songs of the picked genres
    for g in _unique_genres(genre_names):
        mine_g = [f for f in fams if _fits(g, smap.get(f.song))]
        if len(mine_g) < FY_GENRE_MIN_FAMILIAR or len({f.artist for f in mine_g}) < 2:
            continue
        arts = {f.artist for f in mine_g[:2 * FY_GENRE_BLEND]}
        clash = [(p, len(arts & pa) / len(arts | pa)) for p, _m, pa in picked]
        if any(j > FY_GENRE_JACCARD for _p, j in clash):
            log.info("for you: genre %s skipped, overlaps %s", g, [(p, round(j, 2)) for p, j in clash if j > FY_GENRE_JACCARD])
            continue
        head = {f.song for f in mine_g[:FY_GENRE_BLEND]}
        if len(head & heads) > FY_GENRE_USED_MAX * len(head):
            log.info("for you: genre %s skipped, %d of its %d best songs are in earlier genres", g, len(head & heads), len(head))
            continue
        heads |= head
        picked.append((g, mine_g, arts))
        if len(picked) >= FY_GENRE_PLANS:
            break
    return [(g, m) for g, m, _a in picked]


def _now() -> datetime:
    """Server local time: New for You turns over at local Monday 00:00, Release Radar at Friday 00:00."""
    return datetime.now().astimezone()


def _day_start(now: datetime, back: int) -> datetime:
    return (now - timedelta(days=back)).replace(hour=0, minute=0, second=0, microsecond=0)


def _week_start(now: datetime) -> datetime:
    return _day_start(now, now.weekday())


def _friday_start(now: datetime) -> datetime:
    return _day_start(now, (now.weekday() - 4) % 7)


def _repeat_mixes(user_id: int, mine: _Mine) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(On Repeat, Repeat Rewind) entries, DB only. On Repeat: the songs streamed most in the last
    OR_DAYS (OR_MIN_STREAMS at least; ties: played last first). Repeat Rewind: songs streamed
    RW_MIN_STREAMS+ times RW_FROM_DAYS to RW_TO_DAYS ago and at most RW_RECENT_MAX times in the last
    RW_RECENT_DAYS, most streamed then first. Both: max 3 per artist, no filler; a list shorter than
    its minimum is empty."""
    now = datetime.now(timezone.utc)

    def window(lo: int, hi: int | None = None) -> Period:
        return Period(None, None, now.date(), 0, now - timedelta(days=lo), now - timedelta(days=hi) if hi else None)

    with Session(get_engine()) as session:
        lately = _per_track(session, user_id, window(OR_DAYS))
        old = _per_track(session, user_id, window(RW_FROM_DAYS, RW_TO_DAYS))
        recent = _per_track(session, user_id, window(RW_RECENT_DAYS))
    ident = mine.ident

    def per_song(aggs: dict[str, sa.TrackAgg]) -> tuple[Counter[str], dict[str, str]]:
        n: Counter[str] = Counter()
        last: dict[str, str] = {}
        for tid, agg in aggs.items():
            if agg.streams and tid in ident.song_of:
                k = ident.song_of[tid]
                n[k] += agg.streams
                last[k] = max(last.get(k, ""), agg.last or "")
        return n, last

    def pick(order: list[str], size: int, cap: int, least: int) -> tuple[list[dict[str, Any]], set[str]]:
        out: list[dict[str, Any]] = []
        songs: set[str] = set()
        per_artist: Counter[str] = Counter()
        for k in order:
            tid = ident.song_track.get(k)
            if tid is None or tid not in mine.metas or tid not in ident.artist_of:
                continue
            t = parse_track(mine.metas[tid].data)
            if t is None or FY_FILLER.search(t.title) or per_artist[ident.artist_of[tid]] >= cap:
                continue
            per_artist[ident.artist_of[tid]] += 1
            songs.add(k)
            out.append({"track": t.model_dump(mode="json", by_alias=True), "tag": "familiar"})
            if len(out) >= size:
                break
        if len(out) < least:
            return [], set()
        return _spread(out, lambda e: mine.artist_key(e["track"]["artist"], e["track"].get("artistId"))), songs

    n30, last30 = per_song(lately)
    order = sorted((k for k in n30 if n30[k] >= OR_MIN_STREAMS), key=lambda k: last30.get(k, ""), reverse=True)
    order.sort(key=lambda k: -n30[k])
    on_repeat, on_songs = pick(order, OR_SIZE, OR_PER_ARTIST, OR_MIN)
    n_old, _l = per_song(old)
    n_recent, _l = per_song(recent)
    order = sorted((k for k in n_old if n_old[k] >= RW_MIN_STREAMS and n_recent[k] <= RW_RECENT_MAX and k not in on_songs),
                   key=lambda k: (-n_old[k], k))
    rewind, _s = pick(order, RW_SIZE, RW_PER_ARTIST, RW_MIN)
    return on_repeat, rewind


async def _release_radar(user_id: int, fams: list[_Fam], prev: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Release Radar for the week that began last Friday 00:00 (local): songs released in the last
    RR_DAYS from the cached new releases of the user's top artists (`refresh_new_releases`), the
    first RR_ALBUM_TRACKS songs of an album, up to RR_PER_ARTIST of a single or EP, RR_PER_ARTIST per
    artist, the user's favourite artists first. Built once per week: a complete build is reused until
    the next Friday; an incomplete one (new releases not refreshed since Friday, a Spotify lookup
    failed) is built again on the next refresh, the previous list shown meanwhile."""
    friday = _friday_start(now)
    week = friday.date().isoformat()
    old = prev.get("release_radar") or {}
    if old.get("week") == week and old.get("complete"):
        return old
    hit = await run_db(_read, user_id) if spc.enabled() else None
    if hit is None:
        return {**old, "complete": False} if old else {"week": week, "built": iso(friday), "complete": False, "tracks": []}
    data, fetched = hit
    today = now.date()
    affinity: Counter[str] = Counter()
    for f in fams:
        affinity[_name_key(f.name)] += f.score
    items: list[tuple[dict[str, Any], date]] = []
    for i in data.get("items") or []:
        try:
            day = date.fromisoformat(i.get("releaseDate") or "")
        except ValueError:
            continue
        if today - timedelta(days=RR_DAYS) <= day <= today:
            items.append((i, day))
    items.sort(key=lambda x: (-affinity[_name_key(x[0]["artist"])], -x[1].toordinal(), x[0]["kind"] == "single", x[0]["title"]))
    # The source has seen this Friday's releases, every artist answered.
    complete = bool(data.get("complete")) and fetched >= friday.astimezone(timezone.utc)
    tracks: list[s.Track] = []
    per_artist: Counter[str] = Counter()
    seen: set[str] = set()
    lookups = 0
    with spc.background():
        for i, _day in items:
            artist = _name_key(i["artist"])
            sp_id = spc.parse_id(i["browseId"])
            if len(tracks) >= RR_SIZE or per_artist[artist] >= RR_PER_ARTIST or not sp_id:
                continue
            if lookups >= RR_LOOKUPS:
                complete = False
                break
            lookups += 1
            try:
                album = await spc.album(sp_id)
            except spc.SpotifyError as exc:
                log.info("release radar: %s skipped: %s", i["browseId"], exc)
                complete = False
                if "paused" in str(exc):
                    break
                continue
            if not album:
                continue
            take = RR_ALBUM_TRACKS if i.get("kind") == "album" else RR_PER_ARTIST
            meta = album.get("album") or {}
            for row in album.get("tracks") or []:
                if take <= 0 or per_artist[artist] >= RR_PER_ARTIST or len(tracks) >= RR_SIZE:
                    break
                if FY_FILLER.search(row["title"]) or sm.has_own_version(row["title"]):
                    continue
                t = catalog_merge.catalog_track(row, album=meta.get("title") or i["title"], album_id=i["browseId"],
                                                artist_id=i.get("artistId"), art=meta.get("art"))
                if _song_id(t) in seen:
                    continue
                seen.add(_song_id(t))
                tracks.append(t)
                per_artist[artist] += 1
                take -= 1
    entries = [{"track": t.model_dump(mode="json", by_alias=True), "tag": "explore"} for t in tracks]
    if not complete and len(entries) < RR_MIN and old.get("tracks"):
        return {**old, "complete": False}  # a partial build that came up short: the previous list stays
    entries = _spread(entries, lambda e: _name_key(e["track"]["artist"]), entries[0]["track"]["id"] if entries else None)
    return {"week": week, "built": iso(friday), "complete": complete, "tracks": entries if len(entries) >= RR_MIN else []}


async def refresh_for_you(user_id: int) -> None:
    """Read the radio of the user's seed songs and the top songs / related artists of their artists,
    and cache For You, New for You, On Repeat, Release Radar, genre mixes, Repeat Rewind, albums and
    artists. A seed shared by several mixes is read once; artist pages come from caches first
    (FY_ARTIST_FETCH lookups at most); Release Radar reads at most RR_LOOKUPS Spotify albums, once a
    week. New for You keeps the week's list (local Monday to Sunday) across refreshes."""
    mine = await run_db(_mine_of, user_id)
    fams, smap = await run_db(_familiar, user_id, mine)
    genre_names = _genre_ranking(fams, smap)  # song-level genres, weighted by the user's plays
    genre_plans = _pick_genres(genre_names, fams, smap)
    seeds, genre_seeds, mine = await run_db(_seeds, user_id, [g for g, _m in genre_plans], mine, len(genre_plans))
    every = list(dict.fromkeys([*seeds, *(x for _g, gs in genre_seeds for x in gs)]))
    videos = list(dict.fromkeys(v for v, _a in every))
    slots = asyncio.Semaphore(FY_CONCURRENCY)

    async def one(video_id: str) -> list[s.Track] | None:
        async with slots:
            return await _related(video_id)

    results = dict(zip(videos, await asyncio.gather(*(one(v) for v in videos))))
    ok = sum(r is not None for r in results.values())
    if videos and ok == 0:
        _fy_failed_at[user_id] = time.monotonic()  # the old cache stays; polls stop until the cooldown ends
        return
    _fy_failed_at.pop(user_id, None)
    seed_ids = set(videos)
    ranked = _ranked(seeds, results, seed_ids, mine)

    artists: dict[str, dict[str, Any]] = {}  # artist id -> name, because, songs, first rank
    for i, c in enumerate(ranked):
        t: s.Track = c["track"]
        if t.artist_id and not mine.knows_artist(t.artist, t.artist_id):
            a = artists.setdefault(t.artist_id, {"name": primary_artist(t.artist), "because": c["because"], "n": 0, "first": i})
            a["n"] += 1
    top_artists = sorted(artists.items(), key=lambda kv: (-kv[1]["n"], kv[1]["first"]))[:FY_ARTIST_POOL]
    by_video: dict[str, str] = {}
    for v, a in every:
        by_video.setdefault(v, a)  # first seed artist named for a shared video

    # Blends: which familiar songs each one starts from, then the artists their explore songs come from.
    now = _now()
    prev_hit = await run_db(_read_key, _fy_key(user_id))
    prev = prev_hit[0] if prev_hit and prev_hit[0].get("v") in FY_PREV else {}
    new_week = _week_start(now).date().isoformat()
    keep_new = prev.get("new_week") == new_week and isinstance(prev.get("new"), list)
    rng = random.Random(f"{user_id}:{datetime.now(timezone.utc).date().isoformat()}")
    plans: list[tuple[str | None, list[_Fam]]] = [(None, _rotated(fams, FY_BLEND, rng))]
    plans += [(g, _rotated(mine_g, FY_GENRE_BLEND, rng)) for g, mine_g in genre_plans]
    budget = [FY_ARTIST_FETCH]
    blend_artists = [_explore_artists(f) for _g, f in plans]
    info = await _load_artists(list(dict.fromkeys(a for lst in blend_artists for a in lst)), True, budget)
    rel_ids = list(dict.fromkeys(r for a in info.values() for r, _n in a["related"] or []))
    rel_names = {r: n for a in info.values() for r, n in a["related"] or []}
    radio_names = [primary_artist(t.artist) for r in results.values() for t in r or []]
    rgmap = await run_db(genres.cached, list(dict.fromkeys([*rel_names.values(), *radio_names])))
    if genre_plans:  # genre mixes take only artists whose genres are known: look the rest up for later refreshes
        unknown = [n for n in dict.fromkeys([*rel_names.values(), *radio_names]) if n.strip() and rgmap.get(sa.norm(n)) is None]
        genres.schedule(unknown[:FY_GENRE_QUEUE])
    related = [_related_for(arts, info, g, rgmap) for (g, _f), arts in zip(plans, blend_artists)]
    wanted_rel = list(dict.fromkeys(r for rel in related for lst in rel.values() for r in lst if r in rel_ids))
    info.update(await _load_artists([r for r in wanted_rel if r not in info], False, budget))

    names = {**rel_names, **{f.artist_id: f.name for f in fams if f.artist_id}}
    # Genre mixes take only songs whose song genres fit (`_fits`): radio picks and artists' top songs.
    cands: list[s.Track] = []
    if genre_plans:
        cands = [t for r in results.values() for t in r or [] if _is_song(t)]
        cands += [t for a in info.values() for t in a.get("songs") or [] if _is_song(t)]
    cmap = await run_db(_song_genres_of, cands) if cands else {}
    if cands and lastfm.enabled():  # untagged candidates: tagged in the background for later refreshes
        todo = await run_db(song_genres.untagged, list(dict.fromkeys(_pair(t) for t in cands))[:FY_TAG_QUEUE])
        song_genres.enqueue(todo)

    def fit_of(g: str):  # noqa: ANN202
        return lambda t: _fits(g, cmap.get(lastfm.song_key(*_pair(t))))

    radio_of = {g: [c for c in _ranked(gs, results, seed_ids, mine) if fit_of(g)(c["track"])] for g, gs in genre_seeds}
    used: set[str] = set()  # explore songs already in a blend: each in one mix only
    if keep_new:  # this week's New for You stays as built: no blend takes the songs it shows (and spares)
        per_artist: Counter[str] = Counter()
        reserved = 0
        for c in prev["new"]:
            t = s.Track.model_validate(c["track"])
            if reserved >= FY_NEW_RESERVE or mine.song_key(t) in mine.songs:
                continue
            key = mine.artist_key(t.artist, t.artist_id)
            if per_artist[key] < FY_PER_ARTIST:  # as the view picks
                per_artist[key] += 1
                reserved += 1
                used.add(_song_id(t))
    main_songs: set[str] = set()
    genre_songs: set[str] = set()  # song keys in an accepted genre mix: each song in one genre mix only
    fam_of = {f.track.id: f for f in fams}
    stamp = iso(datetime.now(timezone.utc))
    mixes: list[dict[str, Any]] = []
    leftovers: list[s.Track] = []
    n_genres = 0

    def artist_of(e: dict[str, Any]) -> str:
        return mine.artist_key(e["track"]["artist"], e["track"].get("artistId"))

    for (g, fam), arts, rel in zip(plans, blend_artists, related):
        if g is not None:
            if n_genres >= FY_GENRES:
                break
            known = {f.song for f in fam}
            if len(known & genre_songs) > FY_GENRE_USED_MAX * len(known):
                log.info("for you: genre %s skipped, %d of %d songs in earlier genre mixes", g, len(known & genre_songs), len(known))
                continue
            # Songs an earlier genre mix has are out; ones For You has go last (overlap only to fill).
            fam = [f for f in fam if f.song not in genre_songs]
            fam = [f for f in fam if f.song not in main_songs] + [f for f in fam if f.song in main_songs]
        explore = _explore(arts, rel, info, ranked if g is None else radio_of.get(g, []), mine, used, names,
                           None if g is None else fit_of(g))
        tracks = _blend(fam, explore, FY_BLEND if g is None else FY_GENRE_BLEND, mine)
        if g is not None and (len(tracks) < FY_MIX_MIN or sum(e["tag"] == "familiar" for e in tracks) < FY_GENRE_MIN_FAMILIAR):
            continue
        top = (fams[0] if g is None else max(fam, key=lambda f: f.score)) if fam else None
        tracks = _spread(tracks, artist_of, top.track.id if top else None)
        picked = [s.Track.model_validate(e["track"]) for e in tracks]
        used.update(_song_id(t) for t, e in zip(picked, tracks) if e["tag"] == "explore")
        if g is None:
            main_songs.update(mine.song_key(t) for t in picked)
            leftovers = explore
        else:
            n_genres += 1
            genre_songs.update(fam_of[t.id].song if e["tag"] == "familiar" and t.id in fam_of else mine.song_key(t)
                               for t, e in zip(picked, tracks))
        mixes.append({"id": "for-you" if g is None else f"genre:{_slug(g)}", "kind": "for_you" if g is None else "genre",
                      "genre": g, "tracks": tracks, "updated_at": stamp})

    if keep_new:
        new_pool, new_built = prev["new"], prev.get("new_built") or iso(_week_start(now))
    else:
        # New for You: the main radio's unplayed songs (new-to-you artists a little ahead), then For
        # You's unused explore songs; none that a blend already has. Kept until the week ends.
        fresh = sorted(ranked, key=lambda c: (-(c["seeds"] + (0.5 if not mine.knows_artist(c["track"].artist, c["track"].artist_id) else 0)),
                                              c["pos"], c["track"].title.lower()))
        fresh += [{"track": t, "because": None} for t in leftovers]
        taken = set(used)
        fresh = [c for c in fresh if _song_id(c["track"]) not in taken and not taken.add(_song_id(c["track"]))]
        new_pool, new_built = _capped(fresh, FY_POOL), iso(_week_start(now))
    on_repeat, rewind = await run_db(_repeat_mixes, user_id, mine)
    radar = await _release_radar(user_id, fams, prev, now)
    value = {
        "v": FY_VERSION,
        "mixes": mixes,
        "new": new_pool,
        "new_week": new_week,
        "new_built": new_built,
        "on_repeat": on_repeat,
        "repeat_rewind": rewind,
        "release_radar": radar,
        "albums": _albums(list(by_video.items()), results, seed_ids, mine),
        "artists": [s.ForYouArtist(name=a["name"], artist_id=aid, because=a["because"]).model_dump(by_alias=True)
                    for aid, a in top_artists],
        # Background song tagging still running: refresh again soon (FY_FRESH_PARTIAL), not in 12 hours.
        "complete": ok == len(videos) and song_genres.settled(),
        "seeds": len(videos),
        "fetches": FY_ARTIST_FETCH - budget[0],
    }
    await run_db(external_cache.write_cache, _fy_key(user_id), value)


def _start_for_you(user_id: int) -> None:
    task = _fy_tasks.get(user_id)
    if task is not None and not task.done():
        return

    async def job() -> None:
        try:
            await refresh_for_you(user_id)
        except Exception:  # noqa: BLE001 - a background job must not die loudly
            log.exception("for you refresh failed")
        finally:
            _fy_tasks.pop(user_id, None)

    _fy_tasks[user_id] = asyncio.create_task(job())


def _for_you_view(user_id: int) -> tuple[bool, s.HomeForYou, dict | None, datetime | None]:
    """(has history, the cached pool filtered against what the user knows now, raw cache, fetched at)."""
    empty = s.HomeForYou(tracks=[], mixes=[], albums=[], artists=[], pending=False, updated_at=None)
    hit = _read_key(_fy_key(user_id))
    with Session(get_engine()) as session:
        mine = _mine(session, user_id)
    if not mine.metas:
        return False, empty, None, None
    if hit is None:
        return True, empty, None, None
    data, fetched = hit
    shown: set[str] = set()  # songs in an earlier mix: each song is in one mix only

    def pick(pool: list[dict[str, Any]]) -> list[s.Track]:
        tracks: list[s.Track] = []
        per_artist: Counter[str] = Counter()
        for c in pool:
            t = s.Track.model_validate(c["track"])
            key = mine.artist_key(t.artist, t.artist_id)
            if mine.song_key(t) in mine.songs or _song_id(t) in shown or per_artist[key] >= FY_PER_ARTIST:
                continue
            per_artist[key] += 1
            tracks.append(t)
            if len(tracks) >= FY_TRACKS:
                break
        shown.update(_song_id(t) for t in tracks)
        return tracks

    if data.get("v") in FY_READABLE:
        # Blends, On Repeat, Release Radar and Repeat Rewind are served as built (a song played since
        # is now simply familiar); New for You drops what the user has played or liked since, and
        # every song a blend has. Order: For You, New for You, On Repeat, Release Radar, genre mixes,
        # Repeat Rewind.
        stamp = iso(fetched)
        blends = [(m, [s.Track.model_validate(e["track"]) for e in m.get("tracks") or []]) for m in data.get("mixes") or []]
        shown.update(_song_id(t) for _m, ts in blends for t in ts)
        new = pick(data.get("new") or [])
        main: list[s.Track] = []
        head: list[s.ForYouMix] = []
        genre_mixes: list[s.ForYouMix] = []
        for m, ts in blends:
            mix = s.ForYouMix(id=m["id"], kind=m.get("kind") or "genre", genre=m.get("genre"), tracks=ts,
                              updated_at=m.get("updated_at") or stamp)
            if mix.kind == "for_you":
                main = ts
                head.append(mix)
            else:
                genre_mixes.append(mix)
        if new:
            head.append(s.ForYouMix(id="new-for-you", kind="new_for_you", tracks=new, updated_at=data.get("new_built") or stamp))

        def built(entries: list[dict[str, Any]] | None, mix_id: str, kind: str, least: int, updated: str | None) -> list[s.ForYouMix]:
            ts = [s.Track.model_validate(e["track"]) for e in entries or []]
            return [s.ForYouMix(id=mix_id, kind=kind, tracks=ts, updated_at=updated or stamp)] if len(ts) >= least else []

        radar = data.get("release_radar") or {}
        mixes = [
            *head,
            *built(data.get("on_repeat"), "on-repeat", "on_repeat", OR_MIN, None),
            *built(radar.get("tracks"), "release-radar", "release_radar", RR_MIN, radar.get("built")),
            *genre_mixes,
            *built(data.get("repeat_rewind"), "repeat-rewind", "repeat_rewind", RW_MIN, None),
        ]
    else:  # an older cache (unplayed songs only), served until its refresh lands
        main = pick(data.get("tracks") or [])
        mixes = [s.ForYouMix(id="for-you", kind="for_you", genre=None, tracks=main)]
        for m in data.get("mixes") or []:
            tracks = pick(m.get("tracks") or [])
            if len(tracks) >= FY_MIX_MIN:
                mixes.append(s.ForYouMix(id=m["id"], kind="genre", genre=m.get("genre"), tracks=tracks))
            else:
                shown.difference_update(_song_id(t) for t in tracks)  # a left-out mix frees its songs
    fresh = [(s.ForYouAlbum.model_validate(a["album"]), a.get("songs") or 0) for a in data.get("albums") or []]
    fresh = [(a, n) for a, n in fresh if not mine.album_played(a.title, a.album_id, a.artist, a.artist_id)]
    albums = [a for a, n in fresh if n >= 2][:FY_ALBUMS]
    if len(albums) < FY_ALBUM_FILL:
        albums += [a for a, n in fresh if n < 2][:FY_ALBUM_FILL - len(albums)]
    artists = [
        a for a in (s.ForYouArtist.model_validate(x) for x in data.get("artists") or [])
        if not mine.knows_artist(a.name, a.artist_id)
    ][:FY_ARTISTS]
    view = s.HomeForYou(tracks=main, mixes=mixes, albums=albums, artists=artists, pending=False, updated_at=iso(fetched))
    return True, view, data, fetched


@router.get("/for-you", response_model=s.HomeForYou)
async def for_you(user: CurrentUser) -> s.HomeForYou:
    history, view, data, fetched = await run_db(_for_you_view, user.id)
    if not history:  # nothing played or liked yet: nothing to seed from, nothing to wait for
        return view
    if data is not None and fetched is not None and data.get("v") == FY_VERSION:  # an older cache shape is stale
        ttl = FY_FRESH_EMPTY if not data.get("seeds") else FY_FRESH if data.get("complete") else FY_FRESH_PARTIAL
        if datetime.now(timezone.utc) - fetched <= ttl:
            return view
    failed = _fy_failed_at.get(user.id)
    if failed is not None and time.monotonic() - failed < FAIL_COOLDOWN:
        return view
    _start_for_you(user.id)
    return view.model_copy(update={"pending": True})


# ---------------------------------------------------------------- dive in

DIVE_LIMIT = 12
DIVE_MAX_ALBUM_SONGS = 2  # albums with at most this many distinct songs streamed
DIVE_UNHEARD = 3  # ... and at least this many songs left, when the track count is known
DIVE_MIN_ARTIST_STREAMS = 3
DIVE_MAX_ARTIST_SONGS = 3
DIVE_SKIP_TOP_ARTISTS = 10  # the top artists shelf already shows these


def _album_track_count(album_id: str) -> int | None:
    """Tracks on an album, when a cached catalog listing knows (Spotify catalog albums only)."""
    sp_id = spc.parse_id(album_id)
    if not sp_id:
        return None
    hit = external_cache.read_cache(f"spcat:album:{sp_id}", spc.ALBUM_TTL)
    v = hit.get("v") if hit else None
    return len(v["tracks"]) if v and v.get("tracks") else None


def _dive_in(user_id: int) -> s.HomeDiveIn:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, period(days=0, from_=None, to=None, tz=0))
    album_songs: defaultdict[str, set[str]] = defaultdict(set)
    for tid, agg in ctx.all_time.items():
        if agg.streams and tid in ctx.ident.album_of:
            album_songs[ctx.ident.album_of[tid]].add(ctx.ident.song_of[tid])
    albums: list[s.DiveInAlbum] = []
    for k, _acc in sa.ranked(ctx.roll.albums, "streams", lambda k: ctx.ident.albums[k].title.lower()):
        a = ctx.ident.albums[k]
        n = len(album_songs.get(k, ()))
        if not a.album_id or not 1 <= n <= DIVE_MAX_ALBUM_SONGS:
            continue
        count = _album_track_count(a.album_id)
        if count is not None and count < n + DIVE_UNHEARD:
            continue
        # Track count unknown (YouTube albums): skip singles, i.e. "X - Single" or a release named after
        # the songs heard ("A / B" double singles included).
        if count is None:
            heard = [song.split("|", 1)[-1] for song in album_songs[k]]
            name = sa.song_title(a.title)
            if "- single" in a.title.lower() or any(h in name or name in h for h in heard):
                continue
        albums.append(s.DiveInAlbum(
            key=k, title=a.title, artist=ctx.ident.artists[a.artist_key].name, album_id=a.album_id,
            artwork_url=a.artwork_url, played_tracks=n, track_count=count))
        if len(albums) >= DIVE_LIMIT:
            break
    by_streams = sa.ranked(ctx.roll.artists, "streams", lambda k: ctx.ident.artists[k].name.lower())
    top = {k for k, _acc in by_streams[:DIVE_SKIP_TOP_ARTISTS]}
    artists = [
        s.DiveInArtist(key=k, name=a.name, artist_id=a.artist_id, artwork_url=a.artwork_url,
                       played_tracks=len(songs), streams=acc.streams)
        for k, acc in by_streams
        if k not in top and acc.streams >= DIVE_MIN_ARTIST_STREAMS
        and 1 <= len(songs := ctx.roll.artist_songs.get(k, set())) <= DIVE_MAX_ARTIST_SONGS
        and (a := ctx.ident.artists[k]).artist_id
    ][:DIVE_LIMIT]
    return s.HomeDiveIn(albums=albums, artists=artists)


@router.get("/dive-in", response_model=s.HomeDiveIn)
async def dive_in(user: CurrentUser) -> s.HomeDiveIn:
    return await run_db(_dive_in, user.id)
