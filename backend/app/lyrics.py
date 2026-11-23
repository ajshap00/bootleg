"""Lyrics: LRCLIB, then Lyrica-derived providers and YT Music (synced preferred), then Genius, AZLyrics."""
from __future__ import annotations

import asyncio
import re
import time
import unicodedata
from html.parser import HTMLParser

import httpx

from . import schemas as s
from . import youtube_service
from .lyrics_providers import BROWSER_UA, Matcher, lrcmux, netease
from .lyrics_providers.lrc import parse_lrc
from .titles import clean_title

LRCLIB_URL = "https://lrclib.net/api/get"
LRCLIB_SEARCH_URL = "https://lrclib.net/api/search"
GENIUS_SEARCH_URL = "https://genius.com/api/search/multi"
AZ_URL = "https://www.azlyrics.com/lyrics/{artist}/{title}.html"
AZ_BACKOFF_SECONDS = 6 * 3600
DURATION_TOLERANCE = 3.0
PROVIDER_TIMEOUT = 6.0  # per extra provider
SYNCED_BUDGET = 8.0  # total wait for a synced version once LRCLIB has none
_az_blocked_until = 0.0


async def from_lrclib(
    client: httpx.AsyncClient, title: str, artist: str, duration: float | None
) -> s.Lyrics | None:
    params: dict[str, str | int] = {"track_name": title, "artist_name": artist}
    if duration:
        params["duration"] = int(round(duration))
    try:
        resp = await client.get(LRCLIB_URL, params=params, headers={"User-Agent": "Bootleg/1.0"}, timeout=10)
    except httpx.HTTPError:
        return None
    if resp.status_code != 200:
        return None
    try:
        data = resp.json()
    except ValueError:
        return None
    return _lrclib_result(data)


def _lrclib_result(data: dict) -> s.Lyrics | None:
    synced = parse_lrc(data.get("syncedLyrics") or "") or None
    plain = data.get("plainLyrics") or None
    if not synced and not plain:
        return None
    return s.Lyrics(synced=synced, plain=plain, source="lrclib")


_FEAT_RE = re.compile(r"[\(\[]\s*(?:feat|ft|featuring|prod|produced)\b[^\)\]]*[\)\]]", re.IGNORECASE)
_FEAT_TAIL_RE = re.compile(r"\s+(?:feat\.?|ft\.?|featuring|prod\.?)\s+.*$", re.IGNORECASE)
_BRACKETS_RE = re.compile(r"\[[^\]]*\]")
_OFFICIAL_RE = re.compile(r"\(\s*(?:official|lyrics?|audio|video|visuali[sz]er|hd|hq)\b[^\)]*\)", re.IGNORECASE)
_ARTIST_SPLIT_RE = re.compile(r"\s*(?:,|&|;|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\band\b)\s*", re.IGNORECASE)


def lyric_title(title: str) -> str:
    """Title without feat./prod./official/bracket noise, for searching and comparing."""
    text, _ = clean_title(title)
    text = _FEAT_RE.sub(" ", text)
    text = _OFFICIAL_RE.sub(" ", text)
    text = _BRACKETS_RE.sub(" ", text)
    text = _FEAT_TAIL_RE.sub("", text)
    return re.sub(r"\s+", " ", text).strip() or title.strip()


def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"['\u2019\u2018`]", "", text.lower()).replace("&", " and ")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", text)).strip()


def _norm_title(title: str) -> str:
    return _norm(lyric_title(title))


def _primary_artist(artist: str) -> str:
    return _norm(_ARTIST_SPLIT_RE.split(artist.strip(), maxsplit=1)[0])


def _artist_matches(ours: str, theirs: str) -> bool:
    a, b = _primary_artist(ours), _primary_artist(theirs)
    return bool(a and b) and (a == b or a in b or b in a)


async def from_lrclib_search(
    client: httpx.AsyncClient, title: str, artist: str, duration: float | None
) -> s.Lyrics | None:
    clean = lyric_title(title)
    params = {"track_name": clean, "artist_name": artist}
    try:
        resp = await client.get(LRCLIB_SEARCH_URL, params=params, headers={"User-Agent": "Bootleg/1.0"}, timeout=10)
        if resp.status_code != 200:
            return None
        results = resp.json()
    except (httpx.HTTPError, ValueError):
        return None
    if not isinstance(results, list):
        return None
    want = _norm(clean)
    candidates = []
    for r in results:
        if not isinstance(r, dict) or _norm_title(r.get("trackName") or "") != want:
            continue
        if not _artist_matches(artist, r.get("artistName") or ""):
            continue
        d = r.get("duration")
        if duration and isinstance(d, (int, float)) and abs(d - duration) > DURATION_TOLERANCE:
            continue
        if not (r.get("syncedLyrics") or r.get("plainLyrics")):
            continue
        candidates.append(r)
    candidates.sort(key=lambda r: not r.get("syncedLyrics"))
    for r in candidates:
        found = _lrclib_result(r)
        if found:
            return found
    return None


class _LyricsExtractor(HTMLParser):
    """Collects text of Genius lyrics containers (br -> newline, tags stripped)."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.depth = 0  # div depth inside a container; 0 = outside
        self.skip = 0  # div depth inside an excluded block
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list) -> None:
        a = dict(attrs)
        if self.depth == 0:
            if tag == "div" and a.get("data-lyrics-container") == "true":
                self.depth = 1
                if self.parts:
                    self.parts.append("\n")
            return
        if tag == "div":
            self.depth += 1
            if self.skip:
                self.skip += 1
            elif a.get("data-exclude-from-selection") == "true":
                self.skip = 1
        elif tag == "br" and not self.skip:
            self.parts.append("\n")

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        if tag == "br" and self.depth and not self.skip:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "div" and self.depth:
            self.depth -= 1
            if self.skip:
                self.skip -= 1

    def handle_data(self, data: str) -> None:
        if self.depth and not self.skip:
            self.parts.append(data)


_GENIUS_JUNK_RE = re.compile(r"^\s*(?:\d*\s*Embed|You might also like|See .* Live|Get tickets.*)\s*$", re.IGNORECASE)


def extract_genius_lyrics(page: str) -> str | None:
    parser = _LyricsExtractor()
    parser.feed(page)
    parser.close()
    lines = "".join(parser.parts).replace("\xa0", " ").split("\n")
    lines = [l.rstrip() for l in lines]
    # leading header ("12 Contributors...Lyrics") before the first real line
    while lines and (not lines[0].strip() or (len(lines[0]) < 400 and re.search(r"Contributors?.*Lyrics\s*$", lines[0]))):
        lines.pop(0)
    lines = [l for l in lines if not _GENIUS_JUNK_RE.match(l)]
    if lines:
        lines[-1] = re.sub(r"\d*Embed$", "", lines[-1]).rstrip()
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return text or None


async def from_genius(client: httpx.AsyncClient, title: str, artist: str) -> s.Lyrics | None:
    clean = lyric_title(title)
    headers = {"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}
    try:
        resp = await client.get(GENIUS_SEARCH_URL, params={"q": f"{artist} {clean}"}, headers=headers, timeout=10)
        if resp.status_code != 200:
            return None
        sections = resp.json().get("response", {}).get("sections", [])
        want = _norm(clean)
        url = None
        for section in sections:
            for hit in section.get("hits", []):
                r = hit.get("result") or {}
                if hit.get("type") != "song" and r.get("_type") != "song":
                    continue
                theirs = (r.get("primary_artist") or {}).get("name") or r.get("artist_names") or ""
                if _norm_title(r.get("title") or "") == want and _artist_matches(artist, theirs) and r.get("url"):
                    url = r["url"]
                    break
            if url:
                break
        if not url or not url.startswith("https://genius.com/"):
            return None
        page = await client.get(url, headers=headers, timeout=10)
        if page.status_code != 200:
            return None
        plain = extract_genius_lyrics(page.text)
    except (httpx.HTTPError, ValueError, AttributeError, TypeError):
        return None
    return s.Lyrics(plain=plain, source="genius") if plain else None


class _AzExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.armed = False
        self.depth = 0
        self.done = False
        self.parts: list[str] = []

    def handle_comment(self, data: str) -> None:
        if "Usage of azlyrics.com content" in data:
            self.armed = True

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if self.done:
            return
        if self.depth:
            if tag == "div":
                self.depth += 1
            elif tag == "br":
                self.parts.append("\n")
        elif self.armed and tag == "div" and not attrs:
            self.depth = 1

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        if tag == "br" and self.depth and not self.done:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "div" and self.depth:
            self.depth -= 1
            if not self.depth:
                self.done = True

    def handle_data(self, data: str) -> None:
        if self.depth and not self.done:
            self.parts.append(data.replace("\r", "").replace("\n", ""))


def extract_az_lyrics(page: str) -> str | None:
    parser = _AzExtractor()
    parser.feed(page)
    parser.close()
    text = "".join(parser.parts).replace("\r", "")
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(l.rstrip() for l in text.split("\n"))).strip()
    return text or None


async def from_azlyrics(client: httpx.AsyncClient, title: str, artist: str) -> s.Lyrics | None:
    global _az_blocked_until
    if time.time() < _az_blocked_until:
        return None
    primary = re.sub(r"^the\s+", "", _primary_artist(artist))
    slug_artist = re.sub(r"[^a-z0-9]", "", primary)
    slug_title = re.sub(r"[^a-z0-9]", "", _norm_title(title))
    if not slug_artist or not slug_title:
        return None
    headers = {"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}
    try:
        resp = await client.get(AZ_URL.format(artist=slug_artist, title=slug_title), headers=headers, timeout=10)
    except httpx.HTTPError:
        return None
    if resp.status_code in (403, 429):
        _az_blocked_until = time.time() + AZ_BACKOFF_SECONDS
        return None
    if resp.status_code != 200:
        return None
    lowered = resp.text[:20000].lower()
    if "captcha" in lowered or "unusual traffic" in lowered:
        return None
    plain = extract_az_lyrics(resp.text)
    return s.Lyrics(plain=plain, source="azlyrics") if plain else None


def _matcher(title: str, artist: str, duration: float | None) -> Matcher:
    """Accept a provider's track only if title, primary artist and (when both known) duration agree."""
    want = _norm_title(title)

    def matches(their_title: str, their_artist: str, their_duration: float | None) -> bool:
        if _norm_title(their_title) != want or not _artist_matches(artist, their_artist):
            return False
        return not (duration and their_duration and abs(their_duration - duration) > DURATION_TOLERANCE)

    return matches


async def _guarded(coro) -> s.Lyrics | None:
    try:
        return await asyncio.wait_for(coro, PROVIDER_TIMEOUT)
    except Exception:
        return None


async def _first_synced(coros: list, budget: float) -> tuple[s.Lyrics | None, s.Lyrics | None]:
    """Run providers concurrently; return (first synced by list order, first plain by list order).

    Order decides, not arrival: an earlier provider's synced result wins even if a later one
    answers first. Anything still running when `budget` seconds pass counts as a miss.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + budget
    tasks = [asyncio.create_task(_guarded(c)) for c in coros]
    plain: s.Lyrics | None = None
    try:
        for task in tasks:
            if not task.done():
                await asyncio.wait([task], timeout=max(0.0, deadline - loop.time()))
            found = task.result() if task.done() else None
            if found and found.synced:
                return found, plain
            if found and plain is None:
                plain = found
        return None, plain
    finally:
        for task in tasks:
            task.cancel()


async def find_lyrics(
    client: httpx.AsyncClient,
    video_id: str | None,
    title: str | None,
    artist: str | None,
    duration: float | None,
) -> s.Lyrics | None:
    plain: s.Lyrics | None = None
    if title and artist:
        for lookup in (from_lrclib, from_lrclib_search):
            found = await _guarded(lookup(client, title, artist, duration))
            if found and found.synced:
                return found
            plain = plain or found

    coros = []
    if title and artist:
        clean, primary = lyric_title(title), _ARTIST_SPLIT_RE.split(artist.strip(), maxsplit=1)[0] or artist
        matches = _matcher(title, artist, duration)
        coros += [lrcmux.fetch(client, clean, primary, matches), netease.fetch(client, clean, primary, matches)]
    if video_id and not video_id.startswith("sc:"):  # YT Music lyrics exist only for YouTube ids
        coros.append(youtube_service.lyrics(video_id))
    if coros:
        synced, later_plain = await _first_synced(coros, SYNCED_BUDGET)
        if synced:
            return synced
        plain = plain or later_plain
    if plain:
        return plain

    if title and artist:
        found = await _guarded(from_genius(client, title, artist))
        if found:
            return found
        return await _guarded(from_azlyrics(client, title, artist))
    return None
