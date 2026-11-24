"""Pure listening-stats aggregation: track identity (artist / album / song keys), roll-ups, timeline buckets.

No database or network here. The router (`routers/stats.py`) runs the SQL, hands per-track
aggregates to these functions and turns the results into response models.

Keys are stable across ranges because identity is always built from every track the user has
ever played (weighted by all-time plays), never from the range alone:
- artist: the YT Music artistId, else `name:<norm(primary artist)>`. Plays sharing a primary name
  share that name's most common artistId; a name no play carries an id for is resolved through
  the attribution cache (cache-only), so YouTube / SoundCloud / Spotify-import plays merge.
- album: the YT albumId, else `name:<norm(album)>|<norm(primary artist)>`. A name-only album
  (Spotify imports) merges into the albumId that the same artist's tracks with that album name
  (edition words such as "(Deluxe)" removed) carry most often. A `spotify:` catalog albumId is
  used only when no YT albumId carries that name.
- song: `<artist key>|<norm(title without feat.)>`, so the same song played from a Spotify import
  and from YT Music is one row. The row's playable Track prefers a YT Music track.
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal

from .titles import primary_artist
from .unofficial_match import norm, strip_edition

Sort = Literal["streams", "minutes"]
Bucket = Literal["day", "week", "month"]
Resolver = Callable[[list[str]], Mapping[str, "tuple[str, str] | None"]]

_FEAT_RE = re.compile(r"\s*[\(\[]?\s*\b(?:feat|ft|featuring)\b\.?.*$", re.IGNORECASE)


@dataclass(frozen=True)
class Meta:
    """The Track fields stats need, read from stored JSON without full validation."""

    id: str
    title: str
    artist: str
    artist_id: str | None
    album: str | None
    album_id: str | None
    source: str
    artwork_url: str | None
    duration: float
    data: str = field(default="", repr=False, compare=False)  # the full Track JSON

    @classmethod
    def from_json(cls, track_id: str, data: str) -> Meta:
        d = json.loads(data)
        return cls(
            id=track_id, title=d.get("title") or "", artist=d.get("artist") or "", artist_id=d.get("artistId"),
            album=d.get("album"), album_id=d.get("albumId"), source=d.get("source") or "",
            artwork_url=d.get("artworkUrl"), duration=float(d.get("duration") or 0), data=data,
        )


@dataclass
class TrackAgg:
    """One track's plays in a period, as the per-track SQL query returns them. Every field but
    `early_skips` counts streams only (`listens.py`); a track only ever skipped has streams 0."""

    streams: int
    timed: int  # streams that recorded seconds played
    seconds_sum: float
    first: str = ""
    last: str = ""
    early_skips: int = 0  # plays skipped with under 10 s heard (`listens.EARLY_SKIP_SECONDS`)

    def seconds(self, duration: float) -> float:
        """Seconds played: recorded seconds, plus the track's duration for each play without them."""
        return self.seconds_sum + (self.streams - self.timed) * duration


@dataclass
class Acc:
    streams: int = 0
    seconds: float = 0.0
    first: str = ""
    last: str = ""

    def add(self, streams: int, seconds: float, first: str = "", last: str = "") -> None:
        self.streams += streams
        self.seconds += seconds
        if first and (not self.first or first < self.first):
            self.first = first
        if last and last > self.last:
            self.last = last


@dataclass(frozen=True)
class ArtistInfo:
    key: str
    name: str
    artist_id: str | None
    artwork_url: str | None


@dataclass(frozen=True)
class AlbumInfo:
    key: str
    title: str
    artist_key: str
    album_id: str | None
    artwork_url: str | None


@dataclass
class Identity:
    artist_of: dict[str, str]  # track id -> artist key
    album_of: dict[str, str]  # track id -> album key (tracks without an album are absent)
    song_of: dict[str, str]  # track id -> song key
    artists: dict[str, ArtistInfo]
    albums: dict[str, AlbumInfo]
    song_track: dict[str, str]  # song key -> the track id that represents (and plays) it


def key_of(text: str | None) -> str:
    """`norm`, or the casefolded text when norm leaves nothing: non-Latin and punctuation-only
    names ("ラブ", "$$$") would otherwise all share the key "" and merge."""
    return norm(text) or " ".join((text or "").casefold().split())


def song_title(title: str) -> str:
    bare = _FEAT_RE.sub("", title or "")
    return norm(bare) or norm(title) or key_of(bare) or key_of(title)


def _art_rank(m: Meta) -> int:
    """Lower is better: YT Music artwork first, any artwork next, none (Spotify imports) last."""
    if not m.artwork_url:
        return 2
    return 0 if m.source == "ytmusic" else 1


def build_identity(metas: Iterable[Meta], weights: Mapping[str, int], resolve: Resolver | None = None) -> Identity:
    """Artist, album and song keys for every track (see the module docstring)."""
    if resolve is None:
        from .attribution import resolve_names as resolve
    metas = list(metas)
    w = {m.id: weights.get(m.id, 1) for m in metas}
    primary = {m.id: primary_artist(m.artist) for m in metas}

    ids_by_name: defaultdict[str, Counter[str]] = defaultdict(Counter)
    for m in metas:
        if m.artist_id:
            ids_by_name[key_of(primary[m.id])][m.artist_id] += w[m.id]
    # resolve_names keys by plain norm: names it leaves empty cannot be resolved.
    unknown = {primary[m.id] for m in metas if key_of(primary[m.id]) not in ids_by_name and norm(primary[m.id])}
    resolved = resolve(sorted(unknown)) if unknown else {}

    artist_of: dict[str, str] = {}
    canonical: dict[str, str] = {}
    labels: defaultdict[str, Counter[str]] = defaultdict(Counter)
    art: dict[str, tuple[int, int, str]] = {}  # key -> (rank, -weight, url)
    for m in metas:
        name = primary[m.id]
        known = ids_by_name.get(key_of(name))
        artist_id = known.most_common(1)[0][0] if known else None
        if artist_id is None and norm(name) and (match := resolved.get(norm(name))):
            artist_id = match[1]
            canonical[artist_id] = match[0]
        key = artist_id or f"name:{norm(name) or name.strip().lower()}"
        artist_of[m.id] = key
        labels[key][name] += w[m.id]
        if m.artwork_url:
            cand = (_art_rank(m), -w[m.id], m.artwork_url)
            if key not in art or cand < art[key]:
                art[key] = cand
    artists = {
        k: ArtistInfo(
            key=k, name=canonical.get(k) or c.most_common(1)[0][0],
            artist_id=None if k.startswith("name:") else k, artwork_url=art[k][2] if k in art else None,
        )
        for k, c in labels.items()
    }

    # Albums: (album name, artist) -> the albumId most plays with that name carry. A Spotify catalog
    # id (imports enriched from the catalog) is weak: the YT albumId of the same name wins, so one
    # album played from both sources stays one row, and Spotify editions of one name merge.
    album_ids: defaultdict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    spotify_ids: defaultdict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    for m in metas:
        if m.album_id and m.album:
            ids = spotify_ids if m.album_id.startswith("spotify:") else album_ids
            ids[(key_of(strip_edition(m.album)), artist_of[m.id])][m.album_id] += w[m.id]
    album_of: dict[str, str] = {}
    album_titles: defaultdict[str, Counter[str]] = defaultdict(Counter)
    album_artists: defaultdict[str, Counter[str]] = defaultdict(Counter)
    album_art: dict[str, tuple[int, int, str]] = {}
    for m in metas:
        if not m.album and not m.album_id:
            continue
        name_key = (key_of(strip_edition(m.album)), artist_of[m.id])
        weak = bool(m.album_id) and m.album_id.startswith("spotify:")
        if m.album_id and not weak:
            key = m.album_id
        elif name_key in album_ids:
            key = album_ids[name_key].most_common(1)[0][0]
        elif name_key in spotify_ids:
            key = spotify_ids[name_key].most_common(1)[0][0]
        elif m.album_id:
            key = m.album_id
        elif name_key[0]:
            key = f"name:{name_key[0]}|{key_of(primary[m.id])}"
        else:
            continue
        album_of[m.id] = key
        if m.album:
            # A YT title beats a Spotify one for the label: it matches the albumId's page.
            album_titles[key][m.album] += w[m.id] + (10**9 if m.album_id and not weak else 0)
        album_artists[key][artist_of[m.id]] += w[m.id]
        if m.artwork_url:
            cand = (_art_rank(m), -w[m.id], m.artwork_url)
            if key not in album_art or cand < album_art[key]:
                album_art[key] = cand
    albums = {
        k: AlbumInfo(
            key=k, title=album_titles[k].most_common(1)[0][0] if album_titles[k] else "",
            artist_key=album_artists[k].most_common(1)[0][0],
            album_id=None if k.startswith("name:") else k,
            artwork_url=album_art[k][2] if k in album_art else None,
        )
        for k in album_artists
    }

    song_of: dict[str, str] = {}
    best: dict[str, tuple[int, int, int, str]] = {}  # song key -> (spotify?, art rank, -weight, id)
    for m in metas:
        key = f"{artist_of[m.id]}|{song_title(m.title)}"
        song_of[m.id] = key
        cand = (int(m.source == "spotify"), _art_rank(m), -w[m.id], m.id)
        if key not in best or cand < best[key]:
            best[key] = cand
    return Identity(
        artist_of=artist_of, album_of=album_of, song_of=song_of, artists=artists, albums=albums,
        song_track={k: v[3] for k, v in best.items()},
    )


@dataclass
class Rollup:
    total: Acc
    songs: dict[str, Acc]
    artists: dict[str, Acc]
    albums: dict[str, Acc]
    artist_songs: defaultdict[str, set[str]]  # artist key -> song keys played
    artist_albums: defaultdict[str, set[str]]


def roll_up(ident: Identity, metas: Mapping[str, Meta], per_track: Mapping[str, TrackAgg]) -> Rollup:
    total = Acc()
    songs: defaultdict[str, Acc] = defaultdict(Acc)
    artists: defaultdict[str, Acc] = defaultdict(Acc)
    albums: defaultdict[str, Acc] = defaultdict(Acc)
    artist_songs: defaultdict[str, set[str]] = defaultdict(set)
    artist_albums: defaultdict[str, set[str]] = defaultdict(set)
    for tid, agg in per_track.items():
        m = metas.get(tid)
        if m is None or tid not in ident.artist_of or not agg.streams:
            continue
        secs = agg.seconds(m.duration)
        args = (agg.streams, secs, agg.first, agg.last)
        total.add(*args)
        song, artist = ident.song_of[tid], ident.artist_of[tid]
        songs[song].add(*args)
        artists[artist].add(*args)
        artist_songs[artist].add(song)
        if (album := ident.album_of.get(tid)) is not None:
            albums[album].add(*args)
            artist_albums[artist].add(album)
    return Rollup(total, dict(songs), dict(artists), dict(albums), artist_songs, artist_albums)


def ranked(items: Mapping[str, Acc], sort: Sort, label: Callable[[str], str] = lambda k: k) -> list[tuple[str, Acc]]:
    """Most streams (or minutes) first; the other metric, then the label, break ties."""
    if sort == "minutes":
        return sorted(items.items(), key=lambda kv: (-kv[1].seconds, -kv[1].streams, label(kv[0])))
    return sorted(items.items(), key=lambda kv: (-kv[1].streams, -kv[1].seconds, label(kv[0])))


# ---------------------------------------------------------------- loved / skipped

@dataclass
class Outcomes:
    """One song's plays in a period: streams, and plays skipped within the first seconds."""

    streams: int = 0
    early_skips: int = 0

    @property
    def early_skip_rate(self) -> float:
        n = self.streams + self.early_skips
        return self.early_skips / n if n else 0.0


PRIOR_WEIGHT = 5.0  # pseudo-plays at the listener's average early-skip rate added to every song
MIN_LOVED_STREAMS = 3  # a song needs this many streams to be "most loved"
MIN_EARLY_SKIPS = 3  # ... and this many early skips to be "often skipped early"


def love_rank(songs: Mapping[str, Outcomes], limit: int) -> tuple[list[tuple[str, Outcomes]], list[tuple[str, Outcomes]]]:
    """(most loved, most often skipped early) songs, best first.

    The only negative signal is an early skip: a play skipped with under 10 s heard. Leaving a song
    after it became a stream (an interlude, a weak last verse) is not held against it, and plays
    between 10 s and the stream threshold count for nothing either way.

    The early-skip rate is Bayesian-smoothed toward the listener's own average p0 (early skips /
    all streams-or-early-skips in the range): rate = (early + k*p0) / (streams + early + k), with
    k = PRIOR_WEIGHT, so a song skipped once out of two plays is not judged a 50% skip.

    - Most loved: streams * (1 - rate). Streams rank it; early skips pull it down in proportion.
      Needs MIN_LOVED_STREAMS streams. With no early skips recorded at all, this is top streams.
    - Often skipped early: rate * ln(early + 1). A high rate and many early skips both raise it;
      needs MIN_EARLY_SKIPS early skips, so a song skipped once or twice cannot top it.
    """
    early = sum(o.early_skips for o in songs.values())
    plays = sum(o.streams + o.early_skips for o in songs.values())
    p0 = early / plays if plays else 0.0

    def rate(o: Outcomes) -> float:
        return (o.early_skips + PRIOR_WEIGHT * p0) / (o.streams + o.early_skips + PRIOR_WEIGHT)

    loved = sorted(
        ((k, o) for k, o in songs.items() if o.streams >= MIN_LOVED_STREAMS),
        key=lambda kv: (-kv[1].streams * (1 - rate(kv[1])), -kv[1].streams, kv[0]),
    )
    skipped = sorted(
        ((k, o) for k, o in songs.items() if o.early_skips >= MIN_EARLY_SKIPS),
        key=lambda kv: (-rate(kv[1]) * math.log(kv[1].early_skips + 1), -kv[1].early_skips, kv[0]),
    )
    return loved[:limit], skipped[:limit]


def genre_rollup(artists: Mapping[str, Acc], genres_of: Mapping[str, list[str]]) -> tuple[dict[str, Acc], dict[str, list[str]]]:
    """Each artist's plays count fully toward each of its (up to 3) genres.
    Returns per-genre totals and per-genre artist keys (most streamed first)."""
    totals: defaultdict[str, Acc] = defaultdict(Acc)
    members: defaultdict[str, list[tuple[int, str]]] = defaultdict(list)
    for key, acc in artists.items():
        for g in genres_of.get(key) or []:
            totals[g].add(acc.streams, acc.seconds, acc.first, acc.last)
            members[g].append((-acc.streams, key))
    return dict(totals), {g: [k for _n, k in sorted(v)] for g, v in members.items()}


# ---------------------------------------------------------------- timeline

def bucket_for(span_days: int) -> Bucket:
    if span_days <= 92:
        return "day"
    if span_days <= 731:
        return "week"
    return "month"


def bucket_start(d: date, bucket: Bucket) -> date:
    if bucket == "week":
        return d - timedelta(days=d.weekday())  # Monday
    if bucket == "month":
        return d.replace(day=1)
    return d


def _next(d: date, bucket: Bucket) -> date:
    if bucket == "day":
        return d + timedelta(days=1)
    if bucket == "week":
        return d + timedelta(days=7)
    return date(d.year + (d.month == 12), d.month % 12 + 1, 1)


def timeline(daily: Mapping[date, Acc], start: date, end: date) -> tuple[Bucket, list[tuple[date, Acc]]]:
    """Daily totals folded into day / week / month buckets from `start` to `end` (inclusive),
    empty buckets included so the chart's x axis is continuous."""
    bucket = bucket_for((end - start).days + 1)
    out: dict[date, Acc] = {}
    d = bucket_start(start, bucket)
    while d <= end:
        out[d] = Acc()
        d = _next(d, bucket)
    for day, acc in daily.items():
        b = bucket_start(day, bucket)
        if b in out:
            out[b].add(acc.streams, acc.seconds)
    return bucket, list(out.items())
