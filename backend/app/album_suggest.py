"""Album suggestions for the Edit Details sheet: rank candidates from your custom albums, the linked
artists' releases, and your library by how well they match the typed text.

Pure ranking (`match`, `rank`) plus the library query (sync: call through `run_db`). The router
gathers the cached sources; nothing here calls the network.
"""
from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Iterable

from sqlalchemy import text
from sqlmodel import Session, select

from . import custom_albums
from . import schemas as s
from .models import SavedAlbum

SOURCES: tuple[s.AlbumSuggestionSource, ...] = ("custom", "artist", "library")
PER_SOURCE = 12
LIMIT = 30


def norm(value: str) -> str:
    folded = unicodedata.normalize("NFKD", value.casefold())
    folded = "".join(c for c in folded if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w]+", " ", folded).split())


def match(query: str, title: str) -> int | None:
    """0 exact, 1 prefix, 2 a word starts with it, 3 contains it, 4 every typed word starts a word
    of the title; None = no match. An empty query matches everything at 0."""
    q, t = norm(query), norm(title)
    if not q:
        return 0
    if not t:
        return None
    if t == q:
        return 0
    if t.startswith(q):
        return 1
    if f" {q}" in f" {t}":
        return 2
    if q in t:
        return 3
    words = t.split()
    if all(any(w.startswith(part) for w in words) for part in q.split()):
        return 4
    return None


def rank(query: str, candidates: Iterable[s.AlbumSuggestion]) -> list[s.AlbumSuggestion]:
    """Matching candidates by match quality, then source (custom, artist, library), then the
    order given. Duplicates (same album id) keep the best-ranked copy; a custom album that repeats
    a real release of the linked artist is dropped."""
    scored: list[tuple[int, int, int, s.AlbumSuggestion]] = []
    for i, c in enumerate(candidates):
        m = match(query, c.title)
        if m is not None:
            scored.append((m, SOURCES.index(c.source), i, c.model_copy(update={"match": m})))
    scored.sort(key=lambda x: x[:3])
    real = [c.title for _, _, _, c in scored if c.source == "artist"]
    seen: set[str] = set()
    per: dict[str, int] = {}
    out: list[s.AlbumSuggestion] = []
    for _, _, _, c in scored:
        if c.album_id in seen or per.get(c.source, 0) >= PER_SOURCE:
            continue
        if c.source == "custom" and any(custom_albums.same_release(c.title, r) for r in real):
            continue
        seen.add(c.album_id)
        per[c.source] = per.get(c.source, 0) + 1
        out.append(c)
    return out[:LIMIT]


_LIBRARY_SQL = text("""
SELECT data FROM tracks
WHERE json_extract(data, '$.albumId') IS NOT NULL
  AND lower(json_extract(data, '$.album')) LIKE :pat
  AND (id IN (SELECT track_id FROM likes WHERE user_id = :u)
       OR id IN (SELECT e.track_id FROM playlist_entries e JOIN playlists p ON p.id = e.playlist_id
                 WHERE p.user_id = :u)
       OR id IN (SELECT track_id FROM history WHERE user_id = :u AND COALESCE(stream, 1) = 1))
LIMIT 400
""")


def library(session: Session, user_id: int, query: str, artist_ids: list[str]) -> list[s.AlbumSuggestion]:
    """Saved albums, then albums of the stored tracks in your likes, playlists and history.
    With no query, only albums by the linked artists."""
    q = query.strip()
    out: list[s.AlbumSuggestion] = []
    saved = session.exec(select(SavedAlbum).where(SavedAlbum.user_id == user_id)).all()
    for row in saved:
        a = s.AlbumSummary.model_validate_json(row.data)
        if a.kind == "playlist" or not q:  # a saved album has no artist id to match the links
            continue
        out.append(s.AlbumSuggestion(album_id=a.browse_id, title=a.title, artist=a.artist, year=a.year,
                                     artwork_url=a.artwork_url, kind=a.kind, source="library"))
    if not q and not artist_ids:
        return out
    # LIKE on the lowered album needs only the first word (SQLite lowers ASCII only); `match` decides.
    first = norm(q).split()[0] if norm(q) else ""
    pat = f"%{first}%" if first.isascii() else "%"
    counts: dict[str, int] = {}
    albums: dict[str, s.AlbumSuggestion] = {}
    for (data,) in session.execute(_LIBRARY_SQL, {"pat": pat, "u": user_id}).all():
        d = json.loads(data)
        album_id, title = d.get("albumId"), d.get("album")
        if not album_id or not title or (not q and d.get("artistId") not in artist_ids):
            continue
        counts[album_id] = counts.get(album_id, 0) + 1
        albums.setdefault(album_id, s.AlbumSuggestion(
            album_id=album_id, title=title, artist=d.get("artist") or "", artist_id=d.get("artistId"),
            artwork_url=d.get("artworkUrl"), kind="album", source="library"))
    out.extend(a.model_copy(update={"track_count": counts[a.album_id]}) for a in albums.values())
    return out
