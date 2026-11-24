"""Alternative artwork for a song or an album, and validation of a chosen artwork URL.

Sources: the original art, cached catalog pages (album, linked artists' releases, custom albums),
one cached Spotify search and one cached Apple search per request, and YouTube thumbnail URLs
derived from the video id (no YouTube call). Every URL is returned in served form (`/api/img…`).
"""
from __future__ import annotations

import logging
import re
from datetime import timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

from . import album_suggest
from . import itunes
from . import schemas as s
from . import spotify_catalog as spc
from .config import settings
from .stream import _COVER_RE, host_allowed

log = logging.getLogger("bootleg.artwork")
SEARCH_TTL = timedelta(days=30)
UPLOAD_PREFIX = "/api/img/cover/"
UPLOAD_NAME = "art-"  # uploaded artwork files: art-<hex>.<ext> in the covers directory
MAX_URL = 2000


class InvalidArtwork(ValueError):
    pass


def served(url: str) -> str:
    """A chosen artwork URL in served form, or InvalidArtwork. Accepts an uploaded file
    (`/api/img/cover/art-…`), a proxied URL (`/api/img?u=…`) or a plain URL, the last two only on
    an image host the proxy allows."""
    url = url.strip()
    if not url or len(url) > MAX_URL:
        raise InvalidArtwork("artwork URL is empty or too long")
    if url.startswith(UPLOAD_PREFIX):
        name = url[len(UPLOAD_PREFIX):]
        if not _COVER_RE.match(name) or name.startswith(".") or not (settings.covers_dir / name).is_file():
            raise InvalidArtwork("unknown uploaded artwork")
        return url
    if url.startswith("/api/img?"):
        raw = (parse_qs(urlparse(url).query).get("u") or [""])[0]
    else:
        raw = url
    if not host_allowed(raw):
        raise InvalidArtwork("artwork host not allowed")
    return s.proxy_url(raw) or ""


def uploaded_file(url: str | None) -> str | None:
    """The covers-directory file name of an uploaded artwork URL, else None."""
    if not url or not url.startswith(UPLOAD_PREFIX + UPLOAD_NAME):
        return None
    name = url[len(UPLOAD_PREFIX):]
    return name if _COVER_RE.match(name) else None


_NOISE = re.compile(r"\s*[\[(][^\])]*[\])]")


def search_terms(title: str, artist: str) -> str:
    """Catalog search text: bracketed noise ("[LEAK]", "(Original Song)") dropped."""
    return " ".join(f"{_NOISE.sub('', title) or title} {artist}".split())


def youtube_thumbs(track: s.Track) -> list[s.ArtworkSuggestion]:
    if track.source not in ("ytmusic", "youtube"):
        return []
    vid = track.parent_video_id or track.video_id
    if not vid or len(vid) != 11:
        return []
    names = (("maxresdefault", "YouTube (max)"), ("hqdefault", "YouTube (HQ)"), ("sddefault", "YouTube (SD)"))
    return [s.ArtworkSuggestion(url=s.proxy_url(f"https://i.ytimg.com/vi/{vid}/{n}.jpg") or "", label=label,
                                source="youtube") for n, label in names]


async def spotify(title: str, artist: str, albums: bool, more: bool = False) -> list[s.ArtworkSuggestion]:
    """At most one Spotify search (cached 30 days): the art of the top matching songs or albums.
    `more` keeps up to 10 of each (the search's own cap) under a separate cache key and returns up to 12."""
    if not spc.enabled() or not (title or artist):
        return []
    query = search_terms(title, artist)
    keep = 10 if more else 4

    async def make() -> dict[str, list[dict[str, Any]]]:
        d = await spc.search(query)
        return {"tracks": [{"art": t.get("art"), "label": t.get("album") or t.get("title")} for t in d["tracks"][:keep]],
                "albums": [{"art": a.get("art"), "label": a.get("title")} for a in d["albums"][:keep]]}

    try:
        found = await spc._cached(f"artsuggest:sp{':more' if more else ''}:{album_suggest.norm(query)}", SEARCH_TTL, make)  # noqa: SLF001
    except Exception as exc:  # noqa: BLE001  (a failed catalog only drops its suggestions)
        log.info("spotify artwork search failed: %s", exc)
        return []
    rows = found["albums" if albums else "tracks"] + found["tracks" if albums else "albums"]
    return [s.ArtworkSuggestion(url=s.proxy_url(r["art"]) or "", label=r["label"] or "Spotify", source="spotify")
            for r in rows if r.get("art")][:12 if more else 3]


async def apple(title: str, artist: str, albums: bool, more: bool = False) -> list[s.ArtworkSuggestion]:
    """At most one Apple search (cached 30 days): 1000 px art of the top songs or albums.
    `more` searches 15 of both entities (two calls, own cache keys) and returns up to 12."""
    if not (title or artist):
        return []
    term = search_terms(title, artist)
    primary = "album" if albums else "song"
    entities = (primary, "song" if albums else "album") if more else (primary,)
    limit = 15 if more else 4

    def maker(entity: str):
        async def make() -> list[dict[str, Any]]:
            d = await itunes._get("search", {"term": term, "entity": entity, "limit": limit})  # noqa: SLF001
            return [{"art": itunes.artwork(r.get("artworkUrl100"), 1000), "label": r.get("collectionName") or ""}
                    for r in d.get("results") or [] if r.get("artworkUrl100")]
        return make

    rows: list[dict[str, Any]] = []
    for entity in entities:
        key = f"artsuggest:it{':more' if more else ''}:{entity}:{album_suggest.norm(term)}"
        try:
            rows += await itunes._cached(key, SEARCH_TTL, maker(entity))  # noqa: SLF001
        except Exception as exc:  # noqa: BLE001
            log.info("apple artwork search failed: %s", exc)
    return [s.ArtworkSuggestion(url=s.proxy_url(r["art"]) or "", label=r["label"] or "Apple Music", source="apple")
            for r in rows if r.get("art")][:12 if more else 3]


def dedupe(items: list[s.ArtworkSuggestion]) -> list[s.ArtworkSuggestion]:
    seen: set[str] = set()
    out = []
    for it in items:
        if it.url and it.url not in seen:
            seen.add(it.url)
            out.append(it)
    return out
