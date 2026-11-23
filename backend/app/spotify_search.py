"""Spotify-first search: Spotify picks the official songs, albums and artists of `/api/search` (which
ones, their order, titles, artwork, explicit flags); YT Music supplies the audio.

`merge` is pure apart from cache writes: each Spotify song (editions collapsed) is paired with a YT Music
song (same explicit flag), else a video, from the same search (same cleaned title, overlapping
artists, duration within 3 s, same version flags), and the pair keeps YT's ids so it plays at once. Unpaired songs stay
`spotify:<trackId>` and resolve on tap. Albums pair with YT albums the same way `catalog_merge`
maps them (same album title, artist, year within 1); artists pair by exact normalized name. An
unpaired artist keeps `spotify:<artistId>`, and `GET /api/artist/spotify:<id>` serves the YT artist
page of that name (`youtube_artist_id`): there is no Spotify-only artist page.
"""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from . import catalog_merge as cm
from . import external_cache
from . import schemas as s
from . import spotify_catalog as spc
from . import spotify_match as sm
from . import youtube_service as yt
from .cache import TTLCache
from .db import run_db
from .unofficial_match import norm

log = logging.getLogger("bootleg.spotify_search")

DURATION_SLACK = 3.0  # seconds: the same recording on both services
ARTIST_OK = 0.9  # sm.artist_match: a credited artist appears in the other credit
ARTIST_YT_TTL = timedelta(days=30)  # spotify artist id -> YT artist browseId

# Raw Spotify answers by lowercased query, like the YT search cache (failures are not cached).
search_cache: TTLCache[dict[str, list[dict[str, Any]]]] = TTLCache(600)


async def spotify_search(query: str) -> dict[str, list[dict[str, Any]]]:
    key = query.lower()
    hit = search_cache.get(key)
    if hit is None:
        hit = await spc.search(query)
        search_cache.set(key, hit)
    return hit


# ---------------------------------------------------------------- pairing rules

def _title_key(title: str) -> str:
    return sm.normalize(sm.clean_title(title))


def same_recording(row: dict[str, Any], track: s.Track) -> bool:
    """A Spotify track row and a YT Music song or video are the same recording (the explicit flag
    is checked by `_pick`: YT songs carry it, videos never do)."""
    if not _title_key(row["title"]) or _title_key(row["title"]) != _title_key(track.title):
        return False
    if sm.artist_match(row["artist"], track.artist) < ARTIST_OK:
        return False
    if not row.get("duration") or not track.duration or abs(row["duration"] - track.duration) > DURATION_SLACK:
        return False
    return sm.version_flags(row["title"]) == sm.version_flags(track.original_title or track.title)


def _pick(row: dict[str, Any], songs: list[s.Track], videos: list[s.Track], used: set[str]) -> s.Track | None:
    """The YT copy of a Spotify track: a song with the same explicit flag (YT lists clean editions
    as separate songs), else a video (YT Music region-blocks some songs but keeps their official
    audio uploads; videos carry no explicit flag)."""
    explicit = bool(row.get("explicit"))
    for t in songs:
        if t.id not in used and t.explicit == explicit and same_recording(row, t):
            return t
    return next((t for t in videos if t.id not in used and same_recording(row, t)), None)


def _dedupe_tracks(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Spotify lists editions of one recording (explicit and clean, album and single): one row per
    recording, at the first one's place, the explicit edition when there is one."""
    out: list[dict[str, Any]] = []
    for r in rows:
        i = next((i for i, o in enumerate(out) if _title_key(o["title"]) == _title_key(r["title"])
                  and norm(o["artist"]) == norm(r["artist"])
                  and abs((o.get("duration") or 0) - (r.get("duration") or 0)) <= DURATION_SLACK
                  and sm.version_flags(o["title"]) == sm.version_flags(r["title"])), None)
        if i is None:
            out.append(r)
        elif r.get("explicit") and not out[i].get("explicit"):
            out[i] = r
    return out


def _same_album(row: dict[str, Any], album: s.AlbumSummary) -> bool:
    return (
        cm.same_album(row["title"], album.title)
        and bool(album.artist) and sm.artist_match(row["artist"], album.artist) >= ARTIST_OK
        and cm._year_ok(row.get("year"), album.year)
    )


def _dedupe_albums(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Spotify lists explicit and clean twins of one album: keep the first."""
    out: list[dict[str, Any]] = []
    for r in rows:
        if not any(cm.same_album(r["title"], o["title"]) and norm(r["artist"]) == norm(o["artist"]) for o in out):
            out.append(r)
    return out


# ---------------------------------------------------------------- merge

def _merge_artists(sp: list[dict[str, Any]], ytm: list[s.ArtistSummary]) -> list[s.ArtistSummary]:
    by_name: dict[str, s.ArtistSummary] = {}
    for a in ytm:
        by_name.setdefault(norm(a.name), a)
    out: list[s.ArtistSummary] = []
    used: set[str] = set()
    for a in sp:
        match = by_name.get(norm(a["name"]))
        if match is not None and match.browse_id not in used:
            used.add(match.browse_id)
            out.append(match.model_copy(update={"artwork_url": s.proxy_url(a.get("art")) or match.artwork_url}))
        elif match is None:
            out.append(s.ArtistSummary(browse_id=f"{spc.PREFIX}{a['id']}", name=a["name"], artwork_url=s.proxy_url(a.get("art"))))
    return out + [a for a in ytm if a.browse_id not in used]


def _yt_artist_for(names: list[str], artists: list[s.ArtistSummary]) -> str | None:
    """The YT artist browseId of the first credited name, from this search's artists."""
    first = norm(names[0]) if names else ""
    for a in artists:
        if first and norm(a.name) == first and not a.browse_id.startswith(spc.PREFIX):
            return a.browse_id
    return None


def _merge_albums(
    sp: list[dict[str, Any]], ytm: list[s.AlbumSummary],
) -> tuple[list[s.AlbumSummary], dict[str, str], list[dict[str, Any]]]:
    """(albums, {YT browseId: catalog id} for the pairs, unpaired catalog rows)."""
    out: list[s.AlbumSummary] = []
    pairs: dict[str, str] = {}
    unpaired: list[dict[str, Any]] = []
    for row in _dedupe_albums(sp):
        match = next((a for a in ytm if a.browse_id not in pairs and _same_album(row, a)), None)
        if match is not None:
            pairs[match.browse_id] = row["id"]
            out.append(match.model_copy(update={
                "title": row["title"] or match.title,
                "artwork_url": s.proxy_url(row.get("art")) or match.artwork_url,
                "year": row.get("year") or match.year,
            }))
        else:
            unpaired.append(row)
            out.append(cm.album_summary(row))
    return out + [a for a in ytm if a.browse_id not in pairs], pairs, unpaired


def _merge_songs(
    sp: list[dict[str, Any]], ytm: list[s.Track], videos: list[s.Track], artists: list[s.ArtistSummary],
    album_ids: dict[str, str],
) -> tuple[list[s.Track], dict[str, s.Track], list[dict[str, Any]]]:
    """(songs, {YT videoId: merged track}, unpaired rows). Pairs are one to one."""
    out: list[s.Track] = []
    merged: dict[str, s.Track] = {}
    unpaired: list[dict[str, Any]] = []
    for row in _dedupe_tracks(sp):
        album_id = album_ids.get(row.get("albumId") or "", row.get("albumId") or "")
        match = _pick(row, ytm, videos, set(merged))
        if match is not None:
            track = match.model_copy(update={
                "title": row["title"], "artist": row["artist"], "album": row.get("album") or match.album,
                "album_id": match.album_id or album_id or None,
                "artwork_url": s.proxy_url(row.get("art")) or match.artwork_url, "explicit": bool(row.get("explicit")),
            })
            merged[match.id] = track
            out.append(track)
        else:
            unpaired.append(row)
            out.append(cm.catalog_track(
                row, album=row.get("album") or "", album_id=album_id,
                artist_id=_yt_artist_for(row.get("artistNames") or [], artists), art=row.get("art"),
            ))
    return out + [t for t in ytm if t.id not in merged], merged, unpaired


async def merge(query: str, ytr: s.SearchResults, sp: dict[str, list[dict[str, Any]]]) -> s.SearchResults:
    """YT Music results with Spotify's official part (see module doc). Writes the caches that make
    taps fast: catalog tracks (resolve without a lookup), album mappings (album pages merge at
    once), artist names (artist taps) and album -> YT artist links."""
    artists = _merge_artists(sp["artists"], ytr.artists)
    albums, pairs, sp_only_albums = _merge_albums(sp["albums"], ytr.albums)
    # A catalog-only song whose album paired opens the YT album page.
    album_ids = {cat: yt_id for yt_id, cat in pairs.items()}
    songs, merged, unpaired = _merge_songs(sp["tracks"], ytr.songs, ytr.youtube, artists, album_ids)
    youtube = [t for t in ytr.youtube if t.id not in merged]  # a paired video is now a song row

    by_album = {a.browse_id: a for a in albums}
    by_artist = {a.browse_id: a for a in artists}
    top = ytr.top
    if top is not None:
        if top.type == "track" and top.track and top.track.id in merged:
            top = s.TopResult(type="track", track=merged[top.track.id])
        elif top.type == "album" and top.album and top.album.browse_id in by_album:
            top = s.TopResult(type="album", album=by_album[top.album.browse_id])
        elif top.type == "artist" and top.artist and top.artist.browse_id in by_artist:
            top = s.TopResult(type="artist", artist=by_artist[top.artist.browse_id])
    top = yt.smart_top(top, query, artists, youtube)

    items: dict[str, Any] = {}
    for row in unpaired:
        raw = row["id"][len(spc.PREFIX):]
        items[f"spcat:track:{raw}"] = {"v": {k: v for k, v in row.items() if k not in ("art", "artistNames")}}
        if row.get("isrc"):
            items[f"spcat:track-full:{raw}"] = {"v": {k: v for k, v in row.items() if k not in ("art", "artistNames")}}
    for yt_id, cat in pairs.items():
        if yt_id.startswith("MPREb_"):
            items[f"catmap:{yt_id}"] = {"v": cat}
    for row in sp_only_albums:
        artist_id = _yt_artist_for([row["artist"].split(", ")[0]], artists)
        if artist_id:
            items[f"catartist:{row['id']}"] = {"v": artist_id}
    for a in artists:
        if a.browse_id.startswith(spc.PREFIX):
            items[f"spcat:artist-name:{a.browse_id[len(spc.PREFIX):]}"] = {"v": a.name}
    if items:
        await run_db(external_cache.write_many, items)

    return ytr.model_copy(update={
        "top": top, "songs": songs, "albums": albums, "artists": artists, "youtube": youtube, "spotify": True,
    })


def counts(results: s.SearchResults, sp: dict[str, list[dict[str, Any]]]) -> tuple[int, int]:
    """(Spotify songs paired with a YT copy, Spotify songs left resolve-on-tap), for logs."""
    resolve = sum(1 for t in results.songs if t.id.startswith(spc.PREFIX))
    return len(_dedupe_tracks(sp["tracks"])) - resolve, resolve


# ---------------------------------------------------------------- artist taps

async def youtube_artist_id(browse_id: str) -> str | None:
    """`spotify:<artistId>` -> the YT artist browseId of the same name (YT artist search; exact
    normalized name). Cached 30 days; None when YT has no such artist."""
    raw = browse_id[len(spc.PREFIX):]
    hit = await run_db(external_cache.read_cache, f"spcat:artist-yt:{raw}", ARTIST_YT_TTL)
    if hit is not None:
        return hit["v"] or None
    named = await run_db(external_cache.read_cache, f"spcat:artist-name:{raw}", ARTIST_YT_TTL)
    name = named["v"] if named else await spc.artist_name(raw)
    if not name:
        return None
    found = next((a.browse_id for a in await yt.search_artists(name) if norm(a.name) == norm(name)), None)
    await run_db(external_cache.write_cache, f"spcat:artist-yt:{raw}", {"v": found or ""})
    return found
