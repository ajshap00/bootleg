"""Wikipedia/Wikidata client: the only module that calls them. Finds the titles an artist's
discography article lists as mixtapes, EPs or compilations. Cached in SQLite for 7 days.

Wikimedia refuses API clients whose User-Agent has no contact (URL or e-mail), so lookups run
only when the owner sets `BOOTLEG_WIKI_CONTACT`; without it callers fall back to MusicBrainz alone."""
from __future__ import annotations

import logging
import re
from datetime import timedelta
from typing import Any

import httpx

from . import external_cache
from .db import run_db
from .config import settings

log = logging.getLogger("bootleg.wikipedia")

WIKIDATA = "https://www.wikidata.org/w/api.php"
WIKIPEDIA = "https://en.wikipedia.org/w/api.php"
TTL = timedelta(days=7)
CACHE_VERSION = 2  # v2: also the mixtape/free-release section titles alone
DISCOGRAPHY_PROP = "P358"

_HEAD = re.compile(r"^(=+)\s*(.+?)\s*\1\s*$", re.M)
_MIXTAPE_HEAD = re.compile(r"mixtape", re.I)
_FREE_HEAD = re.compile(r"mixtape|free|promotional|street|unofficial", re.I)
_RELEASE_HEAD = re.compile(r"mixtape|\beps?\b|extended play|compilation|album", re.I)
_REF = re.compile(r"<ref[^>]*/>|<ref[^>]*>.*?</ref>", re.S)
_LINK = re.compile(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]")
_TEMPLATE = re.compile(r"\{\{[^{}]*\}\}")
_TAG = re.compile(r"<[^>]+>")
_ITALIC = re.compile(r"''(.+?)''(?!')")
_MAIN = re.compile(r"\{\{\s*(?:main|main article|further)\s*\|([^{}]*)\}\}", re.I)
_NOT_ALBUMS = re.compile(r"production|single|song|video", re.I)


class WikipediaError(Exception):
    """Wikipedia/Wikidata could not be reached or refused the request."""


# ---------------------------------------------------------------- pure parsing

def _clean(text: str) -> str:
    text = _LINK.sub(r"\1", _TEMPLATE.sub("", _REF.sub("", text)))
    return _TAG.sub("", text).replace("'''", "").replace("''", "").strip()


def _sections(wikitext: str, heading: re.Pattern[str]) -> list[str]:
    """Bodies of the sections whose heading matches (each runs to the next heading of its level or higher)."""
    heads = list(_HEAD.finditer(wikitext))
    out = []
    for i, h in enumerate(heads):
        if not heading.search(h.group(2)):
            continue
        level, end = len(h.group(1)), len(wikitext)
        for nxt in heads[i + 1:]:
            if len(nxt.group(1)) <= level:
                end = nxt.start()
                break
        out.append(wikitext[h.end():end])
    return out


def _titles(body: str) -> list[str]:
    """Italic titles of table row headers (`! scope="row" | ''Title''`) and of bullet items that
    start with one (`* ''Title'' (2009)`)."""
    out = []
    for line in _REF.sub("", body).splitlines():
        row_header = line.startswith("!") and "row" in line
        bullet = re.match(r"\*+\s*''", line) is not None
        found = _ITALIC.search(line) if (row_header or bullet) else None
        if found and (title := _clean(found.group(1))):
            out.append(title)
    return out


def mixtape_titles(wikitext: str) -> list[str] | None:
    """Release titles from the mixtape, EP, compilation and album sections, or None when no
    mixtape section lists any title (an artist article with only a "Mixtapes and collaborations"
    career heading is not a mixtape list)."""
    if not any(_titles(body) for body in _sections(wikitext, _MIXTAPE_HEAD)):
        return None
    return list(dict.fromkeys(t for body in _sections(wikitext, _RELEASE_HEAD) for t in _titles(body)))


def free_release_titles(wikitext: str) -> list[str]:
    """Titles from the mixtape / free / promotional release sections only (no albums or EPs):
    the corroboration a Genius project needs to be listed without a MusicBrainz group."""
    return list(dict.fromkeys(t for body in _sections(wikitext, _FREE_HEAD) for t in _titles(body)))


def discography_links(wikitext: str) -> list[str]:
    """Album discography articles named in {{Main|...}} hatnotes ("Drake albums discography")."""
    out = []
    for m in _MAIN.finditer(wikitext):
        for target in m.group(1).split("|"):
            target = target.strip()
            if "=" not in target and "discography" in target.lower() and not _NOT_ALBUMS.search(target):
                out.append(target)
    return out


def pick_discography_titles(titles: list[str]) -> list[str]:
    """Wikidata "discography" (P358) article titles worth reading: not production/singles lists."""
    return [t for t in titles if t and not _NOT_ALBUMS.search(t)]


# ---------------------------------------------------------------- network

def enabled() -> bool:
    return bool(settings.wiki_contact)


def _user_agent() -> str:
    return f"Bootleg/1.0 (self-hosted; {settings.wiki_contact})"


async def _get(client: httpx.AsyncClient, url: str, params: dict[str, Any]) -> dict[str, Any]:
    try:
        resp = await client.get(url, params={**params, "format": "json", "formatversion": 2},
                                headers={"User-Agent": _user_agent(), "Accept": "application/json"})
    except httpx.HTTPError as exc:
        raise WikipediaError(f"transport error: {exc}") from exc
    if resp.status_code != 200:
        raise WikipediaError(f"answered {resp.status_code}")
    return resp.json()


async def _wikitext(client: httpx.AsyncClient, page: str) -> str | None:
    d = await _get(client, WIKIPEDIA, {"action": "parse", "page": page, "prop": "wikitext", "redirects": 1})
    if "error" in d:
        if d["error"].get("code") == "missingtitle":
            return None
        raise WikipediaError(d["error"].get("info") or "parse error")
    return d.get("parse", {}).get("wikitext")


async def _discography_pages(client: httpx.AsyncClient, qid: str) -> list[str]:
    """English article titles to read: the Wikidata "discography" items, else the artist article."""
    ent = (await _get(client, WIKIDATA, {"action": "wbgetentities", "ids": qid, "props": "claims|sitelinks",
                                         "sitefilter": "enwiki"})).get("entities", {}).get(qid, {})
    disc_ids = [c.get("mainsnak", {}).get("datavalue", {}).get("value", {}).get("id")
                for c in ent.get("claims", {}).get(DISCOGRAPHY_PROP, [])]
    disc_ids = [i for i in disc_ids if i]
    pages: list[str] = []
    if disc_ids:
        ents = (await _get(client, WIKIDATA, {"action": "wbgetentities", "ids": "|".join(disc_ids),
                                              "props": "sitelinks", "sitefilter": "enwiki"})).get("entities", {})
        pages = pick_discography_titles([ents.get(i, {}).get("sitelinks", {}).get("enwiki", {}).get("title", "")
                                         for i in disc_ids])
    artist_page = ent.get("sitelinks", {}).get("enwiki", {}).get("title")
    return pages or ([artist_page] if artist_page else [])


def _lists(text: str) -> dict[str, Any] | None:
    titles = mixtape_titles(text)
    return None if titles is None else {"v": titles, "free": free_release_titles(text)}


async def _find_lists(client: httpx.AsyncClient, qid: str) -> dict[str, Any]:
    for page in await _discography_pages(client, qid):
        text = await _wikitext(client, page)
        if text is None:
            continue
        if (found := _lists(text)) is not None:
            return found
        # "Drake discography" redirects to the artist article, whose Discography section
        # points on to "Drake albums discography": follow one hop.
        for link in discography_links(text)[:2]:
            sub = await _wikitext(client, link)
            if sub is not None and (found := _lists(sub)) is not None:
                return found
    return {"v": None, "free": []}


async def _cached_lists(client: httpx.AsyncClient, wikidata_id: str | None) -> dict[str, Any]:
    if not wikidata_id or not enabled():
        return {"v": None, "free": []}
    key = f"wiki:mixtapes:v{CACHE_VERSION}:{wikidata_id}"
    hit = await run_db(external_cache.read_cache, key, TTL)
    if hit is not None:
        return hit
    found = await _find_lists(client, wikidata_id)
    await run_db(external_cache.write_cache, key, found)
    return found


async def mixtape_list(client: httpx.AsyncClient, wikidata_id: str | None) -> list[str] | None:
    """Wikipedia's mixtape/EP/compilation titles for the artist, or None when there is no such list
    (or lookups are off). Raises WikipediaError on failure; failures are not cached."""
    return (await _cached_lists(client, wikidata_id))["v"]


async def free_list(client: httpx.AsyncClient, wikidata_id: str | None) -> list[str]:
    """Only the titles of the mixtape / free / promotional sections ([] without a list); same cache."""
    return (await _cached_lists(client, wikidata_id)).get("free") or []
