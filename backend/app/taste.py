"""Per-user taste profile and the personal search index built with it.

One build (`build`, sync, run through `run_db`) reads the user's listening once and yields:
- the taste profile (`GET /api/me/taste`): top artists and genres, weighted;
- an in-memory index of the user's own songs for `GET /api/search/personal`;
- what `GET /api/search/unreleased` needs (top artists with a YT id, per-track streams, likes).

Streams use the Stats definition and identity (`listens.stream_cond`, `routers/stats._per_track`,
`stats_agg.build_identity`): an artist is the primary credited artist, merged by artistId or
normalized name exactly as Stats merges it, and a song is Stats' song key (one Spotify import and
the YT Music copy of a song are one row; its plays are summed).

Artist score = all-time streams + streams in the last RECENT_DAYS (so recent streams count
double) + LIKE_BONUS per liked track + PLAYLIST_BONUS per track in any of the user's playlists.
Weight = sqrt(score / top score).

Builds are cached per user for TTL seconds (single flight). Each build queues genre lookups for the
top artists missing from the cache, and warms the Unreleased shelf of the top WARM_ARTISTS artists
in the background (two at a time; failures are logged).
"""
from __future__ import annotations

import asyncio
import bisect
import logging
import math
import time
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlmodel import Session, select

from . import genres
from . import schemas as s
from . import stats_agg as sa
from .cache import TTLCache
from .db import get_engine, run_db
from .models import Like, Playlist, PlaylistEntry
from .spotify_match import normalize
from .tracks_repo import iso

log = logging.getLogger("bootleg.taste")

TTL = 900.0  # seconds a build is reused
TOP_ARTISTS = 300
TOP_GENRES = 30
GENRE_ARTISTS = 100  # top artists whose cached genres make up the genre list
RECENT_DAYS = 365  # streams in this many days count twice
LIKE_BONUS = 3.0  # streams credited per liked track
PLAYLIST_BONUS = 1.0  # streams credited per track in the user's playlists (once per track)
WARM_ARTISTS = 5
WARM_CONCURRENCY = 2
WARM_UNRELEASED = True  # tests turn the background Unreleased warm-up off
EXACT_SLOTS = 6  # personal-search places kept for exact titles (see search_index)
PREFIX_MIN = 3  # the last query word matches as a prefix once it has this many characters
# Query words that never have to appear in a title (unless the whole query is made of them).
STOPWORDS = frozenset({"the", "a", "an", "of", "and", "to", "in", "on", "for", "with", "by", "at",
                       "feat", "ft", "featuring"})


@dataclass(frozen=True)
class Entry:
    """One song of the user's: the track that plays it, the user's streams of it, liked."""

    track_id: str
    plays: int
    liked: bool
    size: int = 0  # words in the playable track's title: a title of only the query's words is an exact hit


@dataclass
class Taste:
    profile: s.TasteProfile
    entries: list[Entry]  # best first: most plays, then liked
    words: dict[str, set[int]]  # title word -> entry indexes
    vocab: list[str]  # sorted words, for prefix lookups
    streams: dict[str, int]  # track id -> all-time streams
    likes: frozenset[str]
    yt_artists: list[str]  # top artists' YT ids (UC…), best first
    missing_genres: list[str] = field(default_factory=list)  # top artist names with no cached genres


# ---------------------------------------------------------------- query rule

def title_words(title: str) -> set[str]:
    return set(normalize(title or "").split())


def parse_query(q: str) -> tuple[list[str], bool]:
    """(words every title must hold, whether the last one may match as a prefix). Words are
    `spotify_match.normalize`d; stopwords are dropped unless the query is only stopwords. A query
    under 2 characters (after normalizing) gives no words. The last word is a prefix only when it is
    the last word typed and has PREFIX_MIN+ characters."""
    typed = normalize(q or "").split()
    if len("".join(typed)) < 2:
        return [], False
    kept = [w for w in typed if w not in STOPWORDS] or typed
    return kept, kept[-1] == typed[-1] and len(kept[-1]) >= PREFIX_MIN


def matches(words: set[str], toks: list[str], prefix: bool) -> bool:
    """Every query word is a whole word of the title (the last may be a prefix of one)."""
    if not toks:
        return False
    whole = toks[:-1] if prefix else toks
    if any(w not in words for w in whole):
        return False
    return not prefix or any(w.startswith(toks[-1]) for w in words)


def search_index(t: Taste, q: str, limit: int) -> list[Entry]:
    toks, prefix = parse_query(q)
    if not toks:
        return []
    sets: list[set[int]] = []
    for w in toks[:-1] if prefix else toks:
        if w not in t.words:
            return []
        sets.append(t.words[w])
    if prefix:
        p, found = toks[-1], set()
        i = bisect.bisect_left(t.vocab, p)
        while i < len(t.vocab) and t.vocab[i].startswith(p):
            found |= t.words[t.vocab[i]]
            i += 1
        if not found:
            return []
        sets.append(found)
    hit = sorted(set.intersection(*sets))  # most played first
    # Most played first, but keep EXACT_SLOTS for titles made of only the query's whole words, so
    # "love" still finds Keyshia Cole's "Love" (7 plays) behind dozens of "Love ..." songs.
    whole = set(toks)
    exact = [i for i in hit if t.entries[i].size == len(whole) and whole <= _word_set(t, i, whole)]
    top = hit[: max(limit - EXACT_SLOTS, 0)]
    shown = set(top)
    extra = [i for i in exact if i not in shown][:EXACT_SLOTS]
    shown |= set(extra)
    return [t.entries[i] for i in (top + extra + [i for i in hit if i not in shown])[:limit]]


def _word_set(t: Taste, i: int, want: set[str]) -> set[str]:
    """The query words entry `i`'s title holds as whole words."""
    return {w for w in want if i in t.words.get(w, ())}


# ---------------------------------------------------------------- build (sync, off the loop)

def _yt_id(artist_id: str | None) -> str | None:
    return artist_id if artist_id and artist_id.startswith("UC") else None


def build(user_id: int, now: datetime | None = None) -> Taste:
    from .routers import stats as st  # the router module holds Stats' SQL helpers

    now = now or datetime.now(timezone.utc)
    today = now.date()
    with Session(get_engine()) as session:
        all_time = st._per_track(session, user_id, st.Period(0, None, today, 0, None, None))
        recent = st._per_track(session, user_id, st.Period(
            RECENT_DAYS, today - timedelta(days=RECENT_DAYS - 1), today, 0, now - timedelta(days=RECENT_DAYS), None))
        likes = frozenset(session.exec(select(Like.track_id).where(Like.user_id == user_id)).all())
        listed = set(session.exec(
            select(PlaylistEntry.track_id).join(Playlist, Playlist.id == PlaylistEntry.playlist_id)  # type: ignore[arg-type]
            .where(Playlist.user_id == user_id)
        ).all())
        metas = st._metas(session, list(set(all_time) | likes | listed))
    streams = {tid: a.streams for tid, a in all_time.items()}
    # Same weights as Stats; liked / playlist-only tracks get 0, so they never pick a name or id.
    ident = sa.build_identity(metas.values(), {tid: streams.get(tid, 0) for tid in metas})

    artist_score: defaultdict[str, float] = defaultdict(float)
    song_plays: defaultdict[str, int] = defaultdict(int)
    song_liked: set[str] = set()
    song_words: defaultdict[str, set[str]] = defaultdict(set)
    mine: set[str] = set()  # songs with a stream, a like or a playlist entry
    for tid, m in metas.items():
        if tid not in ident.artist_of:
            continue
        n = streams.get(tid, 0)
        rec = recent[tid].streams if tid in recent else 0
        score = n + rec + (LIKE_BONUS if tid in likes else 0.0) + (PLAYLIST_BONUS if tid in listed else 0.0)
        if score > 0:
            artist_score[ident.artist_of[tid]] += score
        song = ident.song_of[tid]
        song_plays[song] += n
        song_words[song] |= title_words(m.title)
        if tid in likes:
            song_liked.add(song)
        if n or tid in likes or tid in listed:
            mine.add(song)

    ranked = sorted(artist_score.items(), key=lambda kv: (-kv[1], ident.artists[kv[0]].name.lower()))[:TOP_ARTISTS]
    top = ranked[0][1] if ranked else 1.0
    artists = [
        s.TasteArtist(name=ident.artists[k].name, artist_id=_yt_id(ident.artists[k].artist_id),
                      weight=round(math.sqrt(v / top), 4))
        for k, v in ranked
    ]

    # Genres: each of the top artists' cached genres gets that artist's weight.
    names = [a.name for a in artists[:GENRE_ARTISTS]]
    hit = genres.cached(names) if names else {}
    genre_score: defaultdict[str, float] = defaultdict(float)
    missing: list[str] = []
    for a in artists[:GENRE_ARTISTS]:
        key = sa.norm(a.name)
        g = hit.get(key)
        if g is None:
            if key:
                missing.append(a.name)
            continue
        for name in g:
            genre_score[name] += a.weight
    gtop = max(genre_score.values(), default=1.0)
    genre_list = [
        s.TasteGenre(name=g, weight=round(v / gtop, 4))
        for g, v in sorted(genre_score.items(), key=lambda kv: (-kv[1], kv[0]))[:TOP_GENRES]
    ]

    songs = sorted(mine, key=lambda k: (-song_plays[k], k not in song_liked, metas[ident.song_track[k]].title.lower()))
    entries = [
        Entry(ident.song_track[k], song_plays[k], k in song_liked, len(title_words(metas[ident.song_track[k]].title)))
        for k in songs
    ]
    words: defaultdict[str, set[int]] = defaultdict(set)
    for i, k in enumerate(songs):
        for w in song_words[k]:
            words[w].add(i)
    return Taste(
        profile=s.TasteProfile(artists=artists, genres=genre_list, updated_at=iso(now)),
        entries=entries, words=dict(words), vocab=sorted(words), streams=streams, likes=likes,
        yt_artists=[a.artist_id for a in artists if a.artist_id], missing_genres=missing,
    )


# ---------------------------------------------------------------- cache + side effects

_cache: TTLCache[Taste] = TTLCache(TTL, max_items=64)
_background: set[asyncio.Task] = set()


async def taste(user_id: int) -> Taste:
    """This user's build: cached TTL seconds, concurrent misses share one build."""
    return await _cache.get_or_set(str(user_id), lambda: _build(user_id))


async def _build(user_id: int) -> Taste:
    started = time.monotonic()
    t = await run_db(build, user_id)
    log.info("taste profile for user %s: %d songs, %d artists, %.0f ms", user_id, len(t.entries),
             len(t.profile.artists), (time.monotonic() - started) * 1000)
    if t.missing_genres:
        genres.schedule(t.missing_genres)
    if WARM_UNRELEASED and t.yt_artists:
        task = asyncio.ensure_future(_warm(t.yt_artists[:WARM_ARTISTS]))
        _background.add(task)
        task.add_done_callback(_background.discard)
    return t


async def _warm(browse_ids: list[str]) -> None:
    """Fill the Unreleased shelf cache of these artists, WARM_CONCURRENCY at a time."""
    from .routers import catalog  # it imports most of the app

    slots = asyncio.Semaphore(WARM_CONCURRENCY)

    async def one(bid: str) -> None:
        async with slots:
            try:
                await catalog._unreleased_results(bid)
            except Exception as exc:  # noqa: BLE001 - best effort
                log.info("taste: unreleased warm-up for %s failed: %s", bid, exc)

    await asyncio.gather(*(one(b) for b in browse_ids))


def clear() -> None:
    _cache.clear()
