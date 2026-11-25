"""Official catalog (Spotify first, Apple iTunes as fallback) merged into YT Music album and artist pages.

YT Music hides region-blocked tracks and albums: J. Cole's "4 Your Eyez Only" shows 1 of 10
tracks, Drake's "Views" is missing from his artist page. The catalog supplies the full ordered
tracklist; tracks YT has keep their YT ids, the rest become resolve-on-play catalog tracks
(`spotify:<trackId>` / `itunes:<trackId>`), matched to a playable upload when played.

Catalog rows share one shape across providers:
  album: {id: "spotify:<id>" | "itunes:<id>", title, artist, artistId, year, explicit, cleaned,
          trackCount, art, kind: "album" | "single" | "ep"}
  track: {id, title, artist, album, albumId, disc, number, duration, explicit, isrc}
"""
from __future__ import annotations

import logging
import re
from datetime import timedelta
from types import ModuleType
from typing import Any

from . import external_cache
from . import itunes
from . import schemas as s
from . import spotify_catalog as spc
from . import spotify_match as sm
from .db import run_db
from .unofficial_match import norm, strip_edition

log = logging.getLogger("bootleg.catalog")

MAP_TTL = timedelta(days=1)  # YT album browseId -> catalog album id ("" = no catalog match)
ARTIST_LINK_TTL = timedelta(days=30)  # catalog-only album -> the YT artist page that listed it
MIN_ALBUM_TRACKS = 5  # shorter catalog "albums" are EPs/singles: never added to the albums row
TRACK_MATCH = 0.85  # title similarity for a YT track to stand in for a catalog track

# Trailing (unbracketed) edition words: "DAMN. COLLECTORS EDITION." is a different release than "DAMN.".
_EDITION_TAIL = re.compile(
    r"^(?:deluxe|edition|version|expanded|collectors?|anniversary|directorscut|cut|remaster(?:ed)?|bonus|"
    r"complete|special|platinum|extended|reloaded|\d+|year|th|the|s)+$")


# "Tha Carter" vs "Tha Carter III", "Culture" vs "Culture II", "Vol. 2", "Pt. 3": sequels, not subtitles.
_SEQUEL_TAIL = re.compile(r"^(?:pt|part|vol|volume|chapter)?(?:\d+|[ivx]+)$")


class CatalogUnavailable(Exception):
    """Every catalog provider failed (network, rate limit): the caller must not cache "no match"."""


ERRORS = (spc.SpotifyError, itunes.ItunesError, CatalogUnavailable)


def providers() -> list[ModuleType]:
    return [spc, itunes] if spc.enabled() else [itunes]


def provider_for(album_id: str) -> tuple[ModuleType, str] | None:
    for mod in (spc, itunes):
        raw = mod.parse_id(album_id)
        if raw:
            return mod, raw
    return None


# ---------------------------------------------------------------- pure matching

def same_album(a: str, b: str) -> bool:
    """Same release for dedupe and matching: equal titles, equal titles without a bracketed edition
    ("Take Care (Deluxe)" == "Take Care (Deluxe Version)"), or one title extending the other with a
    subtitle ("Black Panther: The Album" == "Black Panther The Album Music From And Inspired By").
    A plain edition tail is a different release ("DAMN." != "DAMN. COLLECTORS EDITION.")."""
    ka, kb = norm(a), norm(b)
    if not ka or not kb:
        return False
    if ka == kb or norm(strip_edition(a)) == norm(strip_edition(b)):
        return True
    short, long_ = sorted((ka, kb), key=len)
    tail = long_[len(short):]
    return (len(short) >= 6 and long_.startswith(short)
            and not _EDITION_TAIL.fullmatch(tail) and not _SEQUEL_TAIL.fullmatch(tail))


def _year_ok(a: str | None, b: str | None) -> bool:
    return not (a and b and a.isdigit() and b.isdigit()) or abs(int(a) - int(b)) <= 1


def pick_album(rows: list[dict[str, Any]], title: str, year: str | None, explicit: bool | None) -> dict[str, Any] | None:
    """The catalog release of a YT album: same title, year within 1, explicit/clean as YT shows it
    (explicit when unknown), then exact title, then the most tracks."""
    cands = [r for r in rows if same_album(r["title"], title) and _year_ok(r.get("year"), year)]
    if not cands:
        return None
    want_clean = explicit is False

    def rank(r: dict[str, Any]) -> tuple[int, int, int, int]:
        exact = norm(r["title"]) == norm(title)
        base = norm(strip_edition(r["title"])) == norm(strip_edition(title))
        edition = (bool(r.get("cleaned")) == want_clean) if want_clean else not r.get("cleaned")
        return (int(exact), int(base), int(edition), r.get("trackCount") or 0)

    return max(cands, key=rank)


def _clean(title: str) -> str:
    return sm.normalize(sm.clean_title(title))


def _matches(cat_title: str, yt_title: str) -> float:
    """Title similarity for pairing a catalog track with a YT track; numbered parts must agree
    ("She's Mine Pt. 1" is not "She's Mine Pt. 2")."""
    if sm._sequel_numbers(cat_title) != sm._sequel_numbers(yt_title):
        return 0.0
    a, b = _clean(cat_title), _clean(yt_title)
    return 1.0 if a == b else sm.title_similarity(a, b)


def catalog_track(row: dict[str, Any], *, album: str, album_id: str, artist_id: str | None, art: str | None) -> s.Track:
    """A resolve-on-play Track for a catalog row (no audio of its own)."""
    return s.Track(
        id=row["id"],
        video_id=row["id"],
        source="spotify" if row["id"].startswith(spc.PREFIX) else "itunes",
        title=row["title"],
        original_title=row["title"],
        artist=row["artist"],
        artist_id=artist_id,
        album=album,
        album_id=album_id,
        duration=float(row.get("duration") or 0),
        artwork_url=s.proxy_url(art),
        explicit=bool(row.get("explicit")),
    )


def merge_tracks(page: s.AlbumPage, cat: dict[str, Any]) -> s.AlbumPage:
    """The catalog's full ordered tracklist; a catalog track YT has is YT's track (playable as is),
    the rest resolve on play. YT tracks the catalog lacks (bonus tracks) stay, at the end. Pages
    that already have every catalog track are returned unchanged."""
    rows = cat["tracks"]
    if len(page.tracks) >= len(rows):
        return page
    # Exact titles pair first, so a near title ("Pt. 1"/"Pt. 2") never takes another row's track.
    paired: dict[int, s.Track] = {}
    left = list(page.tracks)
    for exact in (True, False):
        for i, row in enumerate(rows):
            if i in paired:
                continue
            best = max(left, key=lambda t: _matches(row["title"], t.title), default=None)
            score = _matches(row["title"], best.title) if best is not None else 0.0
            if best is not None and (score == 1.0 if exact else score >= TRACK_MATCH):
                left.remove(best)
                paired[i] = best
    if page.tracks and not paired:
        return page  # not the same album after all: keep YT's page
    out: list[s.Track] = []
    for i, row in enumerate(rows):
        if i in paired:
            out.append(paired[i])
        else:
            out.append(catalog_track(row, album=page.title, album_id=page.browse_id, artist_id=page.artist_id,
                                     art=page.artwork_url or cat["album"].get("art")))
    out += left
    return page.model_copy(update={
        "tracks": out, "track_count": len(out), "duration": sum(t.duration for t in out),
    })


_NOISE = {"official", "audio", "video", "music", "lyrics", "lyric", "visualizer", "visualiser", "hq", "hd",
          "explicit", "clean", "letra", "feat", "ft", "featuring", "prod", "by", "the", "a", "and", "with", "x"}


def extra_words(row: sm.CsvRow, track: s.Track) -> int:
    """Words in the upload's title (before a " | channel" tag) that are neither the song, its
    artists nor upload noise: "Change [Dance Freestyle]" has 2, "Change (Official Audio)" none."""
    head = track.original_title.split(" | ")[0]
    known = set(sm.normalize(f"{row.title} {row.artist.replace(',', ' ')}").split()) | _NOISE
    known |= {w.replace(" ", "") for w in [sm.normalize(row.artist.split(",")[0])]}
    return sum(1 for w in sm.normalize(head).split() if w not in known and not w.isdigit())


def pick_playable(row: sm.CsvRow, candidates: list[s.Track], threshold: float) -> s.Track | None:
    """Among acceptable matches (score >= threshold), the cleanest upload: fewest extra title words
    (dance videos, freestyles, edits), then the official song or the most viewed upload (by order of
    magnitude: a 2-view rip loses to a million-view one), then the best score."""
    scored = [(t, sm.score_match(row, t)) for t in candidates]
    ok = [(t, sc) for t, sc in scored if sc >= threshold]
    if not ok:
        return None
    return min(ok, key=lambda p: (extra_words(row, p[0]), -sm.quality_tier(p[0]), -p[1]))[0]


_SUMMARY_KINDS = {"album", "single", "ep", "playlist", "mixtape"}


def album_summary(row: dict[str, Any]) -> s.AlbumSummary:
    # Catalogs have kinds AlbumSummary doesn't (Spotify "compilation"): show those as albums.
    kind = row.get("kind") if row.get("kind") in _SUMMARY_KINDS else "album"
    return s.AlbumSummary(
        browse_id=row["id"], title=row["title"], artist=row["artist"], year=row.get("year"),
        artwork_url=s.proxy_url(row.get("art")), kind=kind, explicit=bool(row.get("explicit")),
    )


def missing_albums(rows: list[dict[str, Any]], shown_titles: list[str]) -> list[s.AlbumSummary]:
    """Catalog studio albums the YT page does not show (any album, single or EP title counts as
    shown). Singles, EPs and short releases are left out; explicit/clean twins and editions of the
    same release collapse to one (explicit first, then the plain title, then more tracks)."""
    albums = [r for r in rows if r.get("kind") == "album" and (r.get("trackCount") or 0) >= MIN_ALBUM_TRACKS]
    albums = [r for r in albums if not any(same_album(r["title"], t) for t in shown_titles)]
    albums.sort(key=lambda r: (not r.get("explicit"), r.get("cleaned", False),
                               norm(r["title"]) != norm(strip_edition(r["title"])), -(r.get("trackCount") or 0)))
    out: list[dict[str, Any]] = []
    for r in albums:
        if not any(same_album(r["title"], o["title"]) for o in out):
            out.append(r)
    return [album_summary(r) for r in out]


# ---------------------------------------------------------------- provider calls

async def _artist_rows(mod: ModuleType, names: list[str], titles: list[str]) -> list[dict[str, Any]] | None:
    """The provider's releases for the artist whose catalog shares a title with YT's (several artists
    can share a name). None when no candidate confirms."""
    for name in names:
        for cid in (await mod.artist_candidates(name))[:2]:
            rows = await mod.artist_albums(cid)
            if not titles or any(same_album(r["title"], t) for r in rows for t in titles):
                return rows
    return None


def _artist_names(artist: str) -> list[str]:
    first = artist.split(", ")[0].split(" & ")[0].strip()
    return list(dict.fromkeys(n for n in (artist.strip(), first) if n))


async def artist_catalog(name: str, titles: list[str]) -> list[dict[str, Any]] | None:
    """Releases from the first provider that knows the artist; None when none does.
    Raises CatalogUnavailable when every provider failed."""
    failed = 0
    for mod in providers():
        try:
            rows = await _artist_rows(mod, _artist_names(name), titles)
        except ERRORS as exc:
            log.info("catalog artist %r via %s failed: %s", name, mod.__name__, exc)
            failed += 1
            continue
        if rows:
            return rows
    if failed == len(providers()):
        raise CatalogUnavailable(name)
    return None


async def album_by_id(album_id: str) -> dict[str, Any] | None:
    found = provider_for(album_id)
    if found is None:
        return None
    mod, raw = found
    return await mod.album(raw)


async def album_from_map(browse_id: str) -> tuple[bool, dict[str, Any] | None]:
    """(known, catalog album) from the cached YT -> catalog mapping alone; needs no YT page, so it
    runs alongside the YT album call."""
    hit = await run_db(external_cache.read_cache, f"catmap:{browse_id}", MAP_TTL)
    if hit is None:
        return False, None
    return True, (await album_by_id(hit["v"]) if hit["v"] else None)


async def album_for_page(page: s.AlbumPage) -> dict[str, Any] | None:
    """The catalog album for a YT album page by artist lookup + pick (mapping cached), or None."""
    key = f"catmap:{page.browse_id}"
    explicit = any(t.explicit for t in page.tracks) if page.tracks else None
    failed = 0
    for mod in providers():
        try:
            rows = await _artist_rows(mod, _artist_names(page.artist), [page.title])
            row = pick_album(rows or [], page.title, page.year, explicit)
            if row is None:
                continue
            cat = await mod.album(mod.parse_id(row["id"]))
        except ERRORS as exc:
            log.info("catalog album %r via %s failed: %s", page.title, mod.__name__, exc)
            failed += 1
            continue
        if cat:
            await run_db(external_cache.write_cache, key, {"v": row["id"]})
            return cat
    if failed == len(providers()):
        raise CatalogUnavailable(page.title)
    if not failed:
        await run_db(external_cache.write_cache, key, {"v": ""})
    return None


async def remember_artist_page(page: s.ArtistPage, rows: list[dict[str, Any]], added: list[s.AlbumSummary]) -> None:
    """Map each YT release to its catalog album (album pages then skip the artist lookup) and each
    added catalog-only album to this artist page (its album page links back)."""
    items: dict[str, Any] = {}
    for a in page.albums + page.singles:
        if a.browse_id.startswith("MPREb_"):
            row = pick_album(rows, a.title, a.year, a.explicit or None)
            if row:
                items[f"catmap:{a.browse_id}"] = {"v": row["id"]}
    for a in added:
        items[f"catartist:{a.browse_id}"] = {"v": page.browse_id}
    if items:
        await run_db(external_cache.write_many, items)


async def catalog_album_page(album_id: str) -> s.AlbumPage | None:
    """An album page built only from the catalog (`/api/album/spotify:<id>`, `/api/album/itunes:<id>`):
    every track resolves on play."""
    cat = await album_by_id(album_id)
    if not cat:
        return None
    link = await run_db(external_cache.read_cache, f"catartist:{album_id}", ARTIST_LINK_TTL)
    artist_id = link["v"] if link else None
    a = cat["album"]
    tracks = [catalog_track(r, album=a["title"], album_id=album_id, artist_id=artist_id, art=a.get("art"))
              for r in cat["tracks"]]
    return s.AlbumPage(
        browse_id=album_id, kind=a.get("kind") or "album", title=a["title"], artist=a["artist"],
        artist_id=artist_id, year=a.get("year"), artwork_url=s.proxy_url(a.get("art")),
        track_count=len(tracks), duration=sum(t.duration for t in tracks), tracks=tracks,
    )
