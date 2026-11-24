"""Listening stats: overview, artist / album / genre drill-downs (per user).

SQL does the heavy lifting (one GROUP BY track_id per period, one GROUP BY day for the
timeline, both on the covering index `(user_id, played_at, track_id, seconds)`); identity and
roll-ups are pure (`stats_agg`). Request paths never reach the network: artist attribution and
genres are cache reads; missing genres are queued for the background worker (`genres.py`).

Metrics: a stream is one history row that counts as a stream (`listens.py`: 30 s, or half of a
track under a minute); skips are stored too but never counted here, except early skips (under
10 s) by "what you love".
Seconds: imported Spotify plays and live plays from current clients store the seconds actually
listened; live plays from older clients store none and count the track's full duration.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import ColumnElement, and_, case
from sqlmodel import Session, col, func, select

from .. import genres, overrides
from .. import schemas as s
from .. import stats_agg as sa
from ..auth import CurrentUser, current_user
from ..db import get_engine, run_db
from ..listens import early_skip_cond, stream_cond
from ..models import HistoryRow, TrackRow
from ..tracks_repo import iso, parse_track

router = APIRouter(prefix="/api/stats", dependencies=[Depends(current_user)])

RANGES = (7, 30, 90, 180, 365, 0)
GENRE_SCHEDULE_TOP = 30  # artists (most streamed in the range) whose genres a request may queue
MAX_CUSTOM_DAYS = 3660


@dataclass(frozen=True)
class Period:
    days: int | None  # None = custom range
    start: date | None  # local, inclusive; None = since the first play
    end: date  # local, inclusive
    tz: int  # minutes east of UTC
    lo: datetime | None  # UTC bounds for played_at
    hi: datetime | None

    @property
    def all_time(self) -> bool:
        return self.lo is None and self.hi is None

    def model(self) -> s.StatRange:
        return s.StatRange(days=self.days, start=self.start.isoformat() if self.start else None, end=self.end.isoformat())


def _now() -> datetime:
    return datetime.now(timezone.utc)


def period(
    days: Annotated[int | None, Query(description="7, 30, 90, 180, 365; 0 = all time")] = None,
    from_: Annotated[date | None, Query(alias="from")] = None,
    to: Annotated[date | None, Query()] = None,
    tz: Annotated[int, Query(ge=-840, le=840, description="client UTC offset, minutes east")] = 0,
) -> Period:
    """`days` OR a custom `from`/`to` (local ISO dates, both inclusive). Default: last 30 days."""
    offset = timedelta(minutes=tz)
    now = _now()
    today = (now + offset).date()
    if from_ is not None or to is not None:
        if days is not None or from_ is None or to is None:
            raise HTTPException(422, "pass days, or both from and to")
        if not (date(1900, 1, 1) <= from_ and to <= date(2100, 12, 31)):
            raise HTTPException(422, "from and to must fall between 1900 and 2100")
        if from_ > to or (to - from_).days >= MAX_CUSTOM_DAYS:
            raise HTTPException(422, "from must be on or before to, at most 10 years apart")
        lo = datetime.combine(from_, datetime.min.time(), timezone.utc) - offset
        hi = datetime.combine(to + timedelta(days=1), datetime.min.time(), timezone.utc) - offset
        return Period(None, from_, to, tz, lo, hi)
    days = 30 if days is None else days
    if days not in RANGES:
        raise HTTPException(422, f"days must be one of {', '.join(map(str, RANGES))}")
    if days == 0:
        return Period(0, None, today, tz, None, None)
    # Calendar days in the client's zone: today and the days - 1 before it, from local midnight.
    start = today - timedelta(days=days - 1)
    lo = datetime.combine(start, datetime.min.time(), timezone.utc) - offset
    return Period(days, start, today, tz, lo, None)


PeriodDep = Annotated[Period, Depends(period)]
SortQ = Annotated[sa.Sort, Query()]


# ---------------------------------------------------------------- SQL

def _where(user_id: int, p: Period) -> list[ColumnElement[bool]]:
    conds: list[ColumnElement[bool]] = [col(HistoryRow.user_id) == user_id]
    if p.lo is not None:
        conds.append(col(HistoryRow.played_at) >= p.lo)
    if p.hi is not None:
        conds.append(col(HistoryRow.played_at) < p.hi)
    return conds


def _iso_or_empty(v: Any) -> str:
    return v.isoformat() if isinstance(v, datetime) else (v or "")


def _per_track(session: Session, user_id: int, p: Period) -> dict[str, sa.TrackAgg]:
    """Every track played in the period, skip-only ones included (streams 0)."""
    stream = stream_cond()

    def count(cond: ColumnElement[bool]) -> Any:
        return func.coalesce(func.sum(case((cond, 1), else_=0)), 0)

    q = (
        select(
            HistoryRow.track_id, count(stream), count(and_(stream, col(HistoryRow.seconds).is_not(None))),
            func.coalesce(func.sum(case((stream, HistoryRow.seconds))), 0.0),
            func.min(case((stream, HistoryRow.played_at))), func.max(case((stream, HistoryRow.played_at))),
            count(early_skip_cond()),
        )
        .where(*_where(user_id, p))
        .group_by(HistoryRow.track_id)
    )
    return {
        tid: sa.TrackAgg(n, timed, secs, _iso_or_empty(first), _iso_or_empty(last), early)
        for tid, n, timed, secs, first, last, early in session.exec(q).all()
    }


def _metas(session: Session, ids: list[str]) -> dict[str, sa.Meta]:
    out: dict[str, sa.Meta] = {}
    ovs = overrides.current(session)  # corrected details: plays count under the corrected artist
    arts = overrides.album_arts(session)
    for i in range(0, len(ids), 500):
        for tid, data in session.exec(select(TrackRow.id, TrackRow.data).where(col(TrackRow.id).in_(ids[i:i + 500]))).all():
            try:
                out[tid] = sa.Meta.from_json(tid, overrides.apply_json(tid, data, ovs, arts))
            except (ValueError, TypeError, AttributeError):  # an unreadable row: leave it out
                continue
    return out


def _day(p: Period) -> Any:
    if p.tz == 0:  # stored as "YYYY-MM-DD HH:MM:SS.ffffff" (UTC): the day is the first 10 chars
        return func.substr(HistoryRow.played_at, 1, 10)
    return func.date(HistoryRow.played_at, f"{p.tz:+d} minutes")


def _daily(
    session: Session, user_id: int, p: Period, metas: dict[str, sa.Meta], track_ids: list[str] | None = None
) -> dict[date, sa.Acc]:
    """Streams and seconds per local day; `track_ids` limits it to some tracks (drill-downs)."""
    day = _day(p)
    out: dict[date, sa.Acc] = {}
    chunks = [None] if track_ids is None else [track_ids[i:i + 500] for i in range(0, len(track_ids), 500)]
    for chunk in chunks:
        conds = [*_where(user_id, p), stream_cond()]
        if chunk is not None:
            conds.append(col(HistoryRow.track_id).in_(chunk))
        q1 = select(day, func.count(), func.coalesce(func.sum(HistoryRow.seconds), 0.0)).where(*conds).group_by(day)
        for d, n, secs in session.exec(q1).all():
            out.setdefault(date.fromisoformat(d), sa.Acc()).add(n, secs)
        # Live plays carry no seconds: add their tracks' durations (few rows; no JSON in SQL).
        q2 = (
            select(day, HistoryRow.track_id, func.count())
            .where(*conds, col(HistoryRow.seconds).is_(None))
            .group_by(day, HistoryRow.track_id)
        )
        for d, tid, n in session.exec(q2).all():
            m = metas.get(tid)
            if m is not None:
                out[date.fromisoformat(d)].seconds += n * m.duration
    return out


# ---------------------------------------------------------------- shared context

@dataclass
class Ctx:
    p: Period
    metas: dict[str, sa.Meta]
    all_time: dict[str, sa.TrackAgg]
    ident: sa.Identity
    in_range: dict[str, sa.TrackAgg]
    roll: sa.Rollup


def _context(session: Session, user_id: int, p: Period) -> Ctx:
    all_time = _per_track(session, user_id, Period(0, None, p.end, p.tz, None, None))
    metas = _metas(session, list(all_time))
    ident = sa.build_identity(metas.values(), {k: v.streams for k, v in all_time.items()})
    in_range = all_time if p.all_time else _per_track(session, user_id, p)
    return Ctx(p, metas, all_time, ident, in_range, sa.roll_up(ident, metas, in_range))


def _timeline(ctx: Ctx, daily: dict[date, sa.Acc]) -> s.StatTimeline:
    start = ctx.p.start
    if start is None:
        firsts = [d for d in daily if daily[d].streams]
        start = min(firsts) if firsts else ctx.p.end
    bucket, points = sa.timeline(daily, start, ctx.p.end)
    return s.StatTimeline(
        bucket=bucket,
        points=[s.StatPoint(start=d.isoformat(), streams=a.streams, seconds=round(a.seconds, 1)) for d, a in points],
    )


def _track_ids(ctx: Ctx, pred: Any) -> list[str]:
    return [tid for tid in ctx.all_time if tid in ctx.metas and pred(tid)]


def _iso(v: str) -> str | None:
    return iso(datetime.fromisoformat(v)) if v else None


def _tracks(ctx: Ctx, songs: dict[str, sa.Acc], sort: sa.Sort, limit: int | None = None) -> list[s.TrackStat]:
    def title(k: str) -> str:
        return ctx.metas[ctx.ident.song_track[k]].title.lower()

    out: list[s.TrackStat] = []
    for i, (k, acc) in enumerate(sa.ranked(songs, sort, title)[:limit]):
        tid = ctx.ident.song_track[k]
        track = parse_track(ctx.metas[tid].data)
        if track is None:
            continue
        out.append(s.TrackStat(
            rank=i + 1, track=track, streams=acc.streams,
            seconds=round(acc.seconds, 1), artist_key=ctx.ident.artist_of[tid], album_key=ctx.ident.album_of.get(tid),
        ))
    return out


def _artist(ctx: Ctx, key: str, acc: sa.Acc, rank: int, genres_of: dict[str, list[str]]) -> s.ArtistStat:
    a = ctx.ident.artists[key]
    return s.ArtistStat(
        rank=rank, key=key, name=a.name, artist_id=a.artist_id, artwork_url=a.artwork_url,
        streams=acc.streams, seconds=round(acc.seconds, 1), genres=genres_of.get(key, []),
    )


def _albums(ctx: Ctx, albums: dict[str, sa.Acc], sort: sa.Sort, limit: int | None = None) -> list[s.AlbumStat]:
    out: list[s.AlbumStat] = []
    for i, (k, acc) in enumerate(sa.ranked(albums, sort, lambda k: ctx.ident.albums[k].title.lower())[:limit]):
        out.append(_album(ctx, k, acc, i + 1))
    return out


def _album(ctx: Ctx, key: str, acc: sa.Acc, rank: int) -> s.AlbumStat:
    a = ctx.ident.albums[key]
    return s.AlbumStat(
        rank=rank, key=key, title=a.title, artist=ctx.ident.artists[a.artist_key].name, artist_key=a.artist_key,
        album_id=a.album_id, artwork_url=a.artwork_url, streams=acc.streams, seconds=round(acc.seconds, 1),
    )


def _genres_of(ctx: Ctx, artist_keys: list[str]) -> tuple[dict[str, list[str]], list[str]]:
    """Cached genres per artist key, and the names (in the given order) not cached yet."""
    names = {k: ctx.ident.artists[k].name for k in artist_keys}
    hit = genres.cached(list(names.values()))
    out: dict[str, list[str]] = {}
    missing: list[str] = []
    for k, name in names.items():
        g = hit.get(sa.norm(name))
        if g is None:
            if sa.norm(name):
                missing.append(name)
        elif g:
            out[k] = g
    return out, missing


def _rank_of(items: dict[str, sa.Acc], sort: sa.Sort, key: str) -> int:
    return next((i + 1 for i, (k, _a) in enumerate(sa.ranked(items, sort)) if k == key), 0)


def _totals(acc: sa.Acc, **counts: int) -> s.StatTotals:
    return s.StatTotals(streams=acc.streams, seconds=round(acc.seconds, 1), **counts)


# ---------------------------------------------------------------- endpoints

def _overview(user_id: int, p: Period, sort: sa.Sort, limit: int) -> tuple[s.StatsOverview, list[str]]:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, p)
        daily = _daily(session, user_id, p, ctx.metas)
    roll = ctx.roll
    artists_ranked = sa.ranked(roll.artists, sort, lambda k: ctx.ident.artists[k].name.lower())
    genres_of, missing = _genres_of(ctx, [k for k, _a in artists_ranked])
    by_streams = [k for k, _a in sa.ranked(roll.artists, "streams")][:GENRE_SCHEDULE_TOP]
    missing_top = [ctx.ident.artists[k].name for k in by_streams if ctx.ident.artists[k].name in set(missing)]
    genre_totals, members = sa.genre_rollup(roll.artists, genres_of)
    genre_list = []
    for i, (g, acc) in enumerate(sa.ranked(genre_totals, sort)[:limit]):
        keys = members[g]
        genre_list.append(s.GenreStat(
            rank=i + 1, genre=g, streams=acc.streams, seconds=round(acc.seconds, 1), artist_count=len(keys),
            artists=[ctx.ident.artists[k].name for k in keys[:3]],
            artwork_urls=[u for k in keys[:4] if (u := ctx.ident.artists[k].artwork_url)],
        ))
    out = s.StatsOverview(
        range=p.model(), sort=sort,
        totals=_totals(roll.total, tracks=len(roll.songs), artists=len(roll.artists), albums=len(roll.albums),
                       days_active=sum(1 for a in daily.values() if a.streams)),
        timeline=_timeline(ctx, daily),
        tracks=_tracks(ctx, roll.songs, sort, limit),
        artists=[_artist(ctx, k, acc, i + 1, genres_of) for i, (k, acc) in enumerate(artists_ranked[:limit])],
        albums=_albums(ctx, roll.albums, sort, limit),
        genres=genre_list,
    )
    return out, missing_top


@router.get("/overview", response_model=s.StatsOverview)
async def overview(
    user: CurrentUser, p: PeriodDep, sort: SortQ = "streams", limit: Annotated[int, Query(ge=1, le=1000)] = 50
) -> s.StatsOverview:
    out, missing = await run_db(_overview, user.id, p, sort, limit)  # type: ignore[arg-type]
    out.genres_partial = bool(genres.schedule(missing))
    return out


def _artist_stats(user_id: int, key: str, p: Period, sort: sa.Sort) -> tuple[s.ArtistStats, list[str]] | None:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, p)
        if not any(a.streams for tid, a in ctx.all_time.items() if ctx.ident.artist_of.get(tid) == key):
            return None
        daily = _daily(session, user_id, p, ctx.metas, _track_ids(ctx, lambda t: ctx.ident.artist_of.get(t) == key))
    roll = ctx.roll
    acc = roll.artists.get(key, sa.Acc())
    genres_of, missing = _genres_of(ctx, [key])
    songs = {k: roll.songs[k] for k in roll.artist_songs.get(key, ())}
    albums = {k: roll.albums[k] for k in roll.artist_albums.get(key, ())}
    every = [a for tid, a in ctx.all_time.items() if ctx.ident.artist_of.get(tid) == key]
    out = s.ArtistStats(
        range=p.model(), sort=sort,
        artist=_artist(ctx, key, acc, _rank_of(roll.artists, sort, key), genres_of),
        artist_count=len(roll.artists),
        totals=_totals(acc, tracks=len(songs), artists=1 if acc.streams else 0, albums=len(albums),
                       days_active=sum(1 for a in daily.values() if a.streams)),
        first_played=_iso(min((a.first for a in every if a.first), default="")),
        last_played=_iso(max((a.last for a in every), default="")),
        timeline=_timeline(ctx, daily),
        tracks=_tracks(ctx, songs, sort),
        albums=_albums(ctx, albums, sort),
    )
    return out, missing


@router.get("/artist/{key:path}", response_model=s.ArtistStats)
async def artist_stats(key: str, user: CurrentUser, p: PeriodDep, sort: SortQ = "streams") -> s.ArtistStats:
    """`key` = the artistId, or `name:<normalized name>` for an artist without one."""
    res = await run_db(_artist_stats, user.id, key, p, sort)  # type: ignore[arg-type]
    if res is None:
        raise HTTPException(404, "you have not played this artist")
    genres.schedule(res[1])
    return res[0]


def _album_stats(user_id: int, key: str, p: Period, sort: sa.Sort) -> s.AlbumStats | None:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, p)
        if not any(a.streams for tid, a in ctx.all_time.items() if ctx.ident.album_of.get(tid) == key):
            return None
        daily = _daily(session, user_id, p, ctx.metas, _track_ids(ctx, lambda t: ctx.ident.album_of.get(t) == key))
    roll = ctx.roll
    acc = roll.albums.get(key, sa.Acc())
    # Only this album's tracks: the same song can also sit on a single or another album.
    songs: dict[str, sa.Acc] = {}
    for tid, agg in ctx.in_range.items():
        if ctx.ident.album_of.get(tid) == key and tid in ctx.metas and agg.streams:
            songs.setdefault(ctx.ident.song_of[tid], sa.Acc()).add(agg.streams, agg.seconds(ctx.metas[tid].duration))
    every = [a for tid, a in ctx.all_time.items() if ctx.ident.album_of.get(tid) == key]
    return s.AlbumStats(
        range=p.model(), sort=sort, album=_album(ctx, key, acc, _rank_of(roll.albums, sort, key)),
        album_count=len(roll.albums),
        totals=_totals(acc, tracks=len(songs), artists=1 if acc.streams else 0, albums=1 if acc.streams else 0,
                       days_active=sum(1 for a in daily.values() if a.streams)),
        first_played=_iso(min((a.first for a in every if a.first), default="")),
        last_played=_iso(max((a.last for a in every), default="")),
        timeline=_timeline(ctx, daily),
        tracks=_tracks(ctx, songs, sort),
    )


@router.get("/album/{key:path}", response_model=s.AlbumStats)
async def album_stats(key: str, user: CurrentUser, p: PeriodDep, sort: SortQ = "streams") -> s.AlbumStats:
    """`key` = the YT albumId, or `name:<normalized album>|<normalized primary artist>`."""
    res = await run_db(_album_stats, user.id, key, p, sort)  # type: ignore[arg-type]
    if res is None:
        raise HTTPException(404, "you have not played this album")
    return res


GENRE_TRACKS = 100


def _genre_stats(user_id: int, genre: str, p: Period, sort: sa.Sort) -> tuple[s.GenreStats, list[str]]:
    genre = genre.strip().lower()
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, p)
        roll = ctx.roll
        genres_of, missing = _genres_of(ctx, [k for k, _a in sa.ranked(roll.artists, "streams")])
        totals, members = sa.genre_rollup(roll.artists, genres_of)
        keys = set(members.get(genre, []))
        daily = _daily(session, user_id, p, ctx.metas, _track_ids(ctx, lambda t: ctx.ident.artist_of.get(t) in keys)) if keys else {}
    acc = totals.get(genre, sa.Acc())
    artists = {k: roll.artists[k] for k in keys}
    songs = {sk: roll.songs[sk] for k in keys for sk in roll.artist_songs.get(k, ())}
    ranked_artists = sa.ranked(artists, sort, lambda k: ctx.ident.artists[k].name.lower())
    out = s.GenreStats(
        range=p.model(), sort=sort,
        genre=s.GenreStat(
            rank=_rank_of(totals, sort, genre), genre=genre, streams=acc.streams, seconds=round(acc.seconds, 1),
            artist_count=len(keys), artists=[ctx.ident.artists[k].name for k, _a in ranked_artists[:3]],
            artwork_urls=[u for k, _a in ranked_artists[:4] if (u := ctx.ident.artists[k].artwork_url)],
        ),
        totals=_totals(acc, tracks=len(songs), artists=len(keys),
                       albums=len({a for k in keys for a in roll.artist_albums.get(k, ())}),
                       days_active=sum(1 for a in daily.values() if a.streams)),
        timeline=_timeline(ctx, daily),
        artists=[_artist(ctx, k, a, i + 1, genres_of) for i, (k, a) in enumerate(ranked_artists)],
        tracks=_tracks(ctx, songs, sort, GENRE_TRACKS),
    )
    return out, missing[:GENRE_SCHEDULE_TOP]


@router.get("/genre/{genre:path}", response_model=s.GenreStats)
async def genre_stats(genre: str, user: CurrentUser, p: PeriodDep, sort: SortQ = "streams") -> s.GenreStats:
    """Artists in this genre that you played in the range (each with all its plays), and their top tracks."""
    out, missing = await run_db(_genre_stats, user.id, genre, p, sort)  # type: ignore[arg-type]
    out.genres_partial = bool(genres.schedule(missing))
    return out


# ---------------------------------------------------------------- what you actually love

LOVE_LIMIT = 50


def _love_items(ctx: Ctx, items: list[tuple[str, sa.Outcomes]]) -> list[s.LoveStat]:
    out: list[s.LoveStat] = []
    for k, o in items:
        tid = ctx.ident.song_track[k]
        track = parse_track(ctx.metas[tid].data)
        if track is None:
            continue
        out.append(s.LoveStat(
            rank=len(out) + 1, track=track, streams=o.streams, early_skips=o.early_skips,
            early_skip_rate=round(o.early_skip_rate, 4), artist_key=ctx.ident.artist_of[tid], album_key=ctx.ident.album_of.get(tid),
        ))
    return out


def _love(user_id: int, p: Period, limit: int) -> s.LoveStats:
    with Session(get_engine()) as session:
        ctx = _context(session, user_id, p)
    songs: defaultdict[str, sa.Outcomes] = defaultdict(sa.Outcomes)
    for tid, agg in ctx.in_range.items():
        if tid not in ctx.metas or tid not in ctx.ident.song_of:
            continue
        o = songs[ctx.ident.song_of[tid]]
        o.streams += agg.streams
        o.early_skips += agg.early_skips
    loved, skipped = sa.love_rank(songs, limit)
    return s.LoveStats(range=p.model(), loved=_love_items(ctx, loved), skipped=_love_items(ctx, skipped))


@router.get("/love", response_model=s.LoveStats)
async def love(
    user: CurrentUser, p: PeriodDep, limit: Annotated[int, Query(ge=1, le=LOVE_LIMIT)] = 20
) -> s.LoveStats:
    """Most loved (most streamed, early skips counted against) and most often skipped-early songs in the range."""
    return await run_db(_love, user.id, p, limit)  # type: ignore[arg-type]
