"""Lyrics: YT Music audio-track lyrics or LRCLIB, then Lyrica-derived providers (synced preferred), then Genius, AZLyrics."""
from __future__ import annotations

import asyncio
import re
import time
from typing import Any, NamedTuple
from contextvars import ContextVar
from html.parser import HTMLParser

import httpx

from . import schemas as s
from . import youtube_service
from .lyrics_providers import BROWSER_UA, lrcmux, netease
from .lyrics_providers.lrc import parse_lrc
from .titles import clean_title, fold_text, joined_name

LRCLIB_URL = "https://lrclib.net/api/get"
LRCLIB_SEARCH_URL = "https://lrclib.net/api/search"
GENIUS_SEARCH_URL = "https://genius.com/api/search/multi"
AZ_URL = "https://www.azlyrics.com/lyrics/{artist}/{title}.html"
AZ_BACKOFF_SECONDS = 6 * 3600
DURATION_TOLERANCE = 3.0  # a provider's track this close in length is the same song (its words, at least)
# Timed lines are shown only when the cut they were timed to is this close to what plays. True
# matches sit within about 1 s; at 3 s a 313 s record against a 316 s upload ran ~1 s off.
SYNC_TOLERANCE = 2.0
PROVIDER_TIMEOUT = 6.0  # per extra provider
SYNCED_BUDGET = 8.0  # total wait for a synced version once LRCLIB has none
# A synced hit this close to our length is as good as any: taken without waiting for later providers.
EXACT_ENOUGH = 1.0
# Once LRCLIB has a synced hit, how long (from the start of the lookup) an exact YT Music hit may
# still replace it. Both run at once, so this only costs time when YT Music is the slower one.
YT_GRACE = 2.0
# Only plain YouTube ids have YT Music lyrics: not segments ("vid@start"), SoundCloud or
# unresolved spotify:/itunes: ids.
_YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
YT_ATV = "MUSIC_VIDEO_TYPE_ATV"
_az_blocked_until = 0.0


class Timing(NamedTuple):
    """What a result's timed lines were timed to: the evidence `synced_fits` judges."""

    exact: bool  # YT Music's lines for this very audio track (ATV)
    duration: float | None  # length of the cut the lines were timed to, when the source says
    last: float  # time of the last line
    trusted: bool = True  # False: LRCLIB files the same timing more often under another length


def timing(lines: list[s.LyricLine], duration: float | None, exact: bool = False, trusted: bool = True) -> Timing:
    return Timing(exact, duration if duration and duration > 0 else None, max((l.t for l in lines), default=0.0), trusted)


def synced_fits(found: Timing | None, duration: float | None) -> bool:
    """Whether timed lines line up with audio `duration` seconds long. The one rule for showing
    synced lyrics and for the "synced" tag on track rows: many versions of a song exist (other
    cuts, music videos with intros, sped up, live), and lines timed to another one scroll wrong,
    which is worse than plain text. So lines are trusted only when timed to this exact audio (YT
    Music, audio track) or to a cut within SYNC_TOLERANCE of it, never when either length is unknown,
    and never when the last line falls after the end."""
    if found is None or (duration and found.last >= duration):
        return False
    if found.exact:
        return True
    if not (duration and found.duration and found.trusted):
        return False
    return abs(found.duration - duration) <= SYNC_TOLERANCE and found.last < found.duration


def timing_of(found: s.Lyrics | None) -> Timing | None:
    return found._timing if found and found.synced else None


def _timed(found: s.Lyrics | None, t: Timing | None) -> s.Lyrics | None:
    if found and found.synced:
        found._timing = t
    return found


def plain_only(found: s.Lyrics | None) -> s.Lyrics | None:
    """`found` without its timed lines (their words kept as plain text when it has none)."""
    if not found or not found.synced:
        return found
    plain = found.plain or "\n".join(l.text for l in found.synced)
    return s.Lyrics(plain=plain, source=found.source) if plain.strip() else None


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


def _lrclib_result(data: dict, trusted: bool = True) -> s.Lyrics | None:
    synced = parse_lrc(data.get("syncedLyrics") or "") or None
    plain = data.get("plainLyrics") or None
    if not synced and not plain:
        return None
    d = data.get("duration")
    length = float(d) if isinstance(d, (int, float)) else None
    return _timed(s.Lyrics(synced=synced, plain=plain, source="lrclib"), timing(synced or [], length, trusted=trusted))


_FEAT_RE = re.compile(r"[\(\[]\s*(?:feat|ft|featuring|prod|produced)\b[^\)\]]*[\)\]]", re.IGNORECASE)
_FEAT_TAIL_RE = re.compile(r"\s+(?:feat\.?|ft\.?|featuring|prod\.?)\s+.*$", re.IGNORECASE)
_BRACKETS_RE = re.compile(r"\[[^\]]*\]")
_OFFICIAL_RE = re.compile(r"\(\s*(?:official|lyrics?|audio|video|visuali[sz]er|hd|hq)\b[^\)]*\)", re.IGNORECASE)
# " x " splits only with a name after it: "Lil Nas X" is one artist.
_ARTIST_SPLIT_RE = re.compile(
    r"\s*(?:,|&|;|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|(?<=\s)[x×](?=\s+[^\s,&;])|\band\b)\s*", re.IGNORECASE
)
_ANY_GROUP_RE = re.compile(r"\s*[\(\[\{]([^\(\)\[\]\{\}]*)[\)\]\}]")
_DASH_TAIL_RE = re.compile(r"\s+[-\u2013\u2014]\s+.*$")
# Groups naming a version of the song, never its credited artists.
_VERSION_WORDS = {
    "alt", "alternate", "alternative", "intro", "outro", "original", "sample", "version", "remix", "mix",
    "edit", "demo", "leak", "leaked", "snippet", "og", "cdq", "hq", "lq", "live", "session", "studio",
    "extended", "full", "best", "remaster", "remastered", "slowed", "sped", "reverb", "unreleased",
}
# The base song's lyrics would be wrong for these (no vocals, or another part), so no relaxed pass.
_NO_RELAX_RE = re.compile(r"\b(?:instrumental|karaoke|no vocals|(?:part|pt\.?|vol\.?)\s*\d+)\b", re.IGNORECASE)


def lyric_title(title: str) -> str:
    """Title without feat./prod./official/bracket noise, for searching and comparing."""
    text, _ = clean_title(title)
    text = _FEAT_RE.sub(" ", text)
    text = _OFFICIAL_RE.sub(" ", text)
    text = _BRACKETS_RE.sub(" ", text)
    text = _FEAT_TAIL_RE.sub("", text)
    return re.sub(r"\s+", " ", text).strip() or title.strip()


def _norm(text: str) -> str:
    """Letters and digits of any script, lowercased and space-separated; Latin accents stripped."""
    text = re.sub(r"['`]", "", fold_text(text)).replace("&", " and ")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\u0080-\U0010ffff]+", " ", text)).strip()


def _drop_script_alias(title: str) -> str:
    """The title without bracket groups written in another script than the rest ("Idol (アイドル)"
    -> "Idol", "夜に駆ける (Yoru ni Kakeru)" -> "夜に駆ける"): the alias is optional when matching.
    Groups in the title's own script ("Song (Remix)") stay."""
    outer = _norm(_ANY_GROUP_RE.sub(" ", title))
    if not outer:
        return title

    def keep(m: re.Match[str]) -> str:
        alias = _norm(m.group(1))
        return " " if alias and alias.isascii() != outer.isascii() else m.group(0)

    return _ANY_GROUP_RE.sub(keep, title)


def _norm_title(title: str) -> str:
    return _norm(lyric_title(_drop_script_alias(title)))


def base_title(title: str) -> str | None:
    """The song name with every bracket group and " - " tail removed ("Song (Alt Intro & Outro)" ->
    "Song"), for a second, looser lookup. None when that is no looser than `lyric_title`, or when
    the track has no vocals (an instrumental must not show the song's lyrics)."""
    if _NO_RELAX_RE.search(title):
        return None
    text = _DASH_TAIL_RE.sub("", _ANY_GROUP_RE.sub(" ", title))  # before clean_title splits "A - B"
    text, _ = clean_title(text)
    text = _FEAT_TAIL_RE.sub("", re.sub(r"\s+", " ", text)).strip()
    if not _norm(text) or _norm(text) == _norm_title(title):
        return None
    return text


def title_credits(title: str) -> str:
    """Artist names credited in the title's bracket groups ("Song (with Jay-Z & Kanye West)"),
    joined with ", "; groups naming a version ("Alt Intro & Outro") are skipped."""
    names = []
    for group in _ANY_GROUP_RE.findall(title):
        group = re.sub(r"^\s*(?:feat\.?|ft\.?|featuring|with|prod\.?(?:\s+by)?)\s+", "", group, flags=re.IGNORECASE)
        if group.strip() and not set(_norm(group).split()) & _VERSION_WORDS:
            names.append(group.strip())
    # Unbracketed tail: "Song ft Jay-Z", "Song feat. A & B".
    tail = re.search(r"\s(?:feat\.?|ft\.?|featuring|with)\s+(.+)$", _ANY_GROUP_RE.sub(" ", title), re.IGNORECASE)
    if tail and tail.group(1).strip():
        names.append(tail.group(1).strip())
    return ", ".join(names)


def _loose(norm_title: str) -> str:
    """Plural-insensitive form: "buildings" == "building", but "song 2" != "song"."""
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") else w for w in norm_title.split())


def _title_matches(theirs: str, want: str, relaxed: bool = False) -> bool:
    """`want` is our normalised title. Strict: same title after feat./official noise is removed.
    Relaxed: their title's base (bracket groups dropped) equals ours, ignoring plural -s."""
    if _norm_title(theirs) == want:
        return True
    if not relaxed:
        return False
    their_base = _norm(base_title(theirs) or lyric_title(theirs))
    return their_base == want or _loose(their_base) == _loose(want)


def _credited(artist: str) -> list[str]:
    """Credited artists in order, keeping single acts with a separator in their name whole
    ("Simon & Garfunkel", "Tyler, The Creator")."""
    parts: list[str] = []
    text = artist.strip()
    while text:
        m = joined_name(text)
        if m:
            parts.append(m.group(0))
            text = text[m.end():]
            lead = _ARTIST_SPLIT_RE.match(text)
            text = text[lead.end():] if lead else text
        else:
            head, *rest = _ARTIST_SPLIT_RE.split(text, maxsplit=1)
            parts.append(head)
            text = rest[0] if rest else ""
        text = text.strip()
    return [p.strip() for p in parts if p.strip()]


def _artist_names(artist: str) -> set[str]:
    return {n for n in (_norm(part) for part in _credited(artist)) if n}


def _primary_artist(artist: str) -> str:
    return _norm(_primary_artist_raw(artist))


def _artist_matches(ours: str, theirs: str) -> bool:
    """Any credited artist on one side names (whole words) a credited artist on the other."""
    def contains(a: str, b: str) -> bool:
        # Spaceless equality too: "JayZ" == "JAY-Z", "A$AP" spellings, "Lil Uzi" vs "LilUzi".
        return f" {a} " in f" {b} " or a.replace(" ", "") == b.replace(" ", "")

    return any(contains(a, b) or contains(b, a) for a in _artist_names(ours) for b in _artist_names(theirs))


def _trusted_lengths(results: list[dict]) -> list[bool]:
    """Per LRCLIB record: False when the same timed lines (all their timestamps) are filed more
    often under another length. Uploaders copy one timing onto records of other cuts (one Monster
    timing sits under 200, 205, 219, 227 and 231 s; a 169 s Devil In A New Dress record ends at
    325 s), so a record's length proves nothing on its own. The length most copies agree on (within
    SYNC_TOLERANCE) must hold a strict majority of the copies; a record shorter than its own last
    line cannot be the cut the lines were timed to, so it is untrusted and has no vote."""
    prints = [
        tuple(round(l.t, 2) for l in parse_lrc(r.get("syncedLyrics") or "")) if isinstance(r, dict) else ()
        for r in results
    ]
    lengths = [r.get("duration") if isinstance(r, dict) and isinstance(r.get("duration"), (int, float)) else None for r in results]
    by_print: dict[tuple, list[float]] = {}
    for fp, d in zip(prints, lengths):
        if fp and d is not None and d > fp[-1]:
            by_print.setdefault(fp, []).append(d)

    out = []
    for fp, d in zip(prints, lengths):
        if not fp or d is None:
            out.append(True)  # no timing to judge, or no length (`synced_fits` refuses that anyway)
            continue
        ds = by_print.get(fp, [])
        out.append(d > fp[-1] and 2 * sum(abs(d - o) <= SYNC_TOLERANCE for o in ds) > len(ds))
    return out


async def from_lrclib_search(
    client: httpx.AsyncClient, title: str, artist: str, duration: float | None, relaxed: bool = False
) -> s.Lyrics | None:
    """Best LRCLIB search hit for title + artist. A hit whose timing does not fit our length
    (`synced_fits`: another cut, an alt intro) still gives its words, as plain lyrics."""
    clean = lyric_title(title)
    params = {"track_name": clean, "artist_name": artist}
    if relaxed:  # LRCLIB finds nothing for "Highs & Lows" but plenty for "Highs and Lows"
        params = {"track_name": re.sub(r"\s*&\s*", " and ", clean), "artist_name": _primary_artist_raw(artist)}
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
    for r, trusted in zip(results, _trusted_lengths(results)):
        if not isinstance(r, dict) or not _title_matches(r.get("trackName") or "", want, relaxed):
            continue
        if not _artist_matches(artist, r.get("artistName") or ""):
            continue
        found = _lrclib_result(r, trusted)
        if not found:
            continue
        d = r.get("duration")
        gap = abs(d - duration) if duration and isinstance(d, (int, float)) else 0.0
        fits = synced_fits(timing_of(found), duration)
        candidates.append((not fits, gap > DURATION_TOLERANCE, not found.synced, _norm_title(r.get("trackName") or "") != want, gap, found))
    candidates.sort(key=lambda c: c[:5])
    for misfit, *_, found in candidates:
        return plain_only(found) if misfit else found
    return None


def _primary_artist_raw(artist: str) -> str:
    return next(iter(_credited(artist)), "") or artist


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


async def from_genius(client: httpx.AsyncClient, title: str, artist: str, relaxed: bool = False) -> s.Lyrics | None:
    clean = lyric_title(title)
    headers = {"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}
    query_artist = _primary_artist_raw(artist) if relaxed else artist
    try:
        resp = await client.get(GENIUS_SEARCH_URL, params={"q": f"{query_artist} {clean}"}, headers=headers, timeout=10)
        if resp.status_code != 200:
            return None
        sections = resp.json().get("response", {}).get("sections", [])
        want = _norm(clean)
        exact = loose = None
        for section in sections:
            for hit in section.get("hits", []):
                r = hit.get("result") or {}
                if hit.get("type") != "song" and r.get("_type") != "song":
                    continue
                credited = ", ".join(
                    filter(None, [(r.get("primary_artist") or {}).get("name"), r.get("artist_names")])
                )
                if not (r.get("url") and _artist_matches(artist, credited)):
                    continue
                if _norm_title(r.get("title") or "") == want:
                    exact = exact or r["url"]
                elif _title_matches(r.get("title") or "", want, relaxed):
                    loose = loose or r["url"]
        url = exact or loose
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


def _ytmusic_blocking(video_id: str) -> tuple[s.Lyrics | None, str | None]:
    """YT Music lyrics for `video_id`, plus that track's video type from the same watch playlist."""
    ytm = youtube_service._ytmusic()
    watch = ytm.get_watch_playlist(video_id, limit=1) or {}
    video_type = next(
        (t.get("videoType") for t in watch.get("tracks") or [] if isinstance(t, dict) and t.get("videoId") == video_id),
        None,
    )
    browse_id = watch.get("lyrics")
    if not browse_id:
        return None, video_type
    try:
        data = ytm.get_lyrics(browse_id, timestamps=True)
    except TypeError:
        data = ytm.get_lyrics(browse_id)
    lines = (data or {}).get("lyrics")
    if isinstance(lines, list):
        synced = [s.LyricLine(t=(l.start_time or 0) / 1000, text=l.text) for l in lines if getattr(l, "text", None)]
        found = s.Lyrics(synced=synced or None, plain="\n".join(l.text for l in lines), source="ytmusic")
        return found, video_type
    return (s.Lyrics(synced=None, plain=lines, source="ytmusic") if lines else None), video_type


async def from_ytmusic(video_id: str) -> tuple[s.Lyrics | None, str | None]:
    """Raises youtube_service.ExtractionError on failure, so a lookup can tell it from a miss."""
    return await youtube_service._call("Lyrics lookup failed", _ytmusic_blocking, video_id)


class _YtMusic:
    """YT Music as a ranked source. Its timed lyrics are timed to the song's audio track (ATV), so
    they are exact for an ATV id and unproven for anything else (a music video's intro shifts them)."""

    def __init__(self, video_id: str) -> None:
        self.video_id = video_id

    async def fetch(self) -> s.Lyrics | None:
        found, video_type = await from_ytmusic(self.video_id)
        return _timed(found, timing(found.synced, None, exact=video_type == YT_ATV) if found and found.synced else None)


class _Matcher:
    """Accept a provider's track only if title, an artist and (when both known) duration agree.
    Remembers the length of the last track it accepted (None when unknown), the cut its lines were
    timed to."""

    def __init__(self, title: str, artist: str, duration: float | None, relaxed: bool = False) -> None:
        self.want = _norm_title(title)
        self.artist = artist
        self.duration = duration
        self.relaxed = relaxed
        self.their_duration: float | None = None

    def __call__(self, their_title: str, their_artist: str, their_duration: float | None) -> bool:
        if not _title_matches(their_title, self.want, self.relaxed) or not _artist_matches(self.artist, their_artist):
            return False
        gap = abs(their_duration - self.duration) if self.duration and their_duration else None
        if gap is not None and gap > DURATION_TOLERANCE:
            return False
        self.their_duration = their_duration
        return True


async def _matched(provider: Any, client: httpx.AsyncClient, title: str, artist: str, matches: _Matcher) -> s.Lyrics | None:
    """`provider.fetch`, its timed lines marked with the length of the track `matches` accepted."""
    found = await provider.fetch(client, title, artist, matches)
    return _timed(found, timing(found.synced, matches.their_duration) if found and found.synced else None)


class _Run:
    """Per-lookup flags: some provider timed out or failed, so a miss may not be a real miss; and
    whether only synced lyrics are wanted (no plain-text-only fallbacks)."""

    incomplete = False
    synced_only = False


_run: ContextVar[_Run | None] = ContextVar("lyrics_run", default=None)


def _mark_incomplete() -> None:
    run = _run.get()
    if run is not None:
        run.incomplete = True


async def _guarded(coro) -> s.Lyrics | None:
    try:
        return await asyncio.wait_for(coro, PROVIDER_TIMEOUT)
    except Exception:  # a timeout or a failure: no answer, which is not the same as "no lyrics"
        _mark_incomplete()
        return None


async def _best_synced(
    sources: list[Any], budget: float, duration: float | None
) -> tuple[s.Lyrics | None, s.Lyrics | None]:
    """Run providers concurrently; return (best synced, first plain by list order).

    `sources` are provider calls (or already running tasks). Only timed lines that fit our length
    (`synced_fits`) count as synced; the rest give their words, as plain. Best synced = smallest
    gap between the cut they were timed to and ours (exact: 0), since a closer cut has timestamps
    closer to what plays. Ties go to list order, not arrival. The first synced hit within
    EXACT_ENOUGH, in list order, is returned without waiting for the rest. Anything still running
    when `budget` seconds pass is a miss.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + budget
    tasks = [c if isinstance(c, asyncio.Task) else asyncio.create_task(_guarded(c)) for c in sources]
    plain: s.Lyrics | None = None
    best: tuple[float, s.Lyrics] | None = None
    try:
        for task in tasks:
            if not task.done():
                await asyncio.wait([task], timeout=max(0.0, deadline - loop.time()))
            if not task.done():
                _mark_incomplete()
            found = task.result() if task.done() else None
            t = timing_of(found)
            if found and t and synced_fits(t, duration):
                gap = 0.0 if t.exact or not (duration and t.duration) else abs(t.duration - duration)
                if best is None or gap < best[0]:
                    best = (gap, found)
                if best[0] <= EXACT_ENOUGH:
                    break
            elif found and plain is None:
                plain = plain_only(found)
        return (best[1] if best else None), plain
    finally:
        for task in tasks:
            task.cancel()


class LyricsLookup(NamedTuple):
    lyrics: s.Lyrics | None
    # False when a provider timed out or failed: a miss or a plain-only result may only be
    # temporary, so cache it briefly, not for the normal TTL.
    complete: bool
    # What `lyrics.synced` was timed to (None without synced lines), for `synced_fits` later.
    timing: Timing | None = None


async def lookup_lyrics(
    client: httpx.AsyncClient,
    video_id: str | None,
    title: str | None,
    artist: str | None,
    duration: float | None,
    synced_only: bool = False,
) -> LyricsLookup:
    run = _Run()
    run.synced_only = synced_only
    token = _run.set(run)
    try:
        found = await find_lyrics(client, video_id, title, artist, duration)
    finally:
        _run.reset(token)
    # A mixtape segment's bounds come from chapter marks, a few seconds either way: never synced.
    if found and found.synced and (_is_segment(video_id) or not synced_fits(timing_of(found), duration)):
        found = plain_only(found)
    return LyricsLookup(found, not run.incomplete, timing_of(found))


def _is_segment(video_id: str | None) -> bool:
    return bool(video_id and "@" in video_id)


async def find_lyrics(
    client: httpx.AsyncClient,
    video_id: str | None,
    title: str | None,
    artist: str | None,
    duration: float | None,
) -> s.Lyrics | None:
    """Exact title first; on a miss, retry with the base title ("Song (Alt Intro & Outro)" -> "Song")
    and any artists the title credits, accepting the base song's lyrics."""
    found = await _lookup(client, video_id, title, artist, duration)
    if found or not (title and artist):
        return found
    if _NO_RELAX_RE.search(title):
        return None
    # A title with nothing to strip still gets the relaxed pass: it tolerates "Buildings" vs "Building".
    stripped = base_title(title)
    base = stripped or lyric_title(title)
    credits = title_credits(title)
    # Relaxed queries use the first-named artist; a second pass leads with the title's credits
    # (an uploader as `artist`, the real artists in "Song (Jay-Z & Kanye West)").
    for artists in [f"{artist}, {credits}", f"{credits}, {artist}"] if credits else [artist]:
        found = await _lookup(client, None, base, artists, duration, relaxed=True)
        if found:
            # The title names another version ("Song (Alt Intro)"): the base song's words fit, its timing may not.
            return plain_only(found) if stripped else found
    return None


async def _exact_yt(yt: _YtMusic | None, task: asyncio.Task | None, started: float) -> s.Lyrics | None:
    """The YT Music result if it is an exact (ATV) synced hit, waiting for it until YT_GRACE."""
    if not (yt and task):
        return None
    loop = asyncio.get_running_loop()
    if not task.done():
        await asyncio.wait([task], timeout=max(0.0, started + YT_GRACE - loop.time()))
    found = task.result() if task.done() else None
    t = timing_of(found)
    return found if t and t.exact else None


async def _lookup(
    client: httpx.AsyncClient,
    video_id: str | None,
    title: str | None,
    artist: str | None,
    duration: float | None,
    relaxed: bool = False,
) -> s.Lyrics | None:
    plain: s.Lyrics | None = None
    run = _run.get()
    # The warm-up (synced_only) spares YouTube: its shelves are fan uploads, whose YT Music timing
    # is never exact, and an audio track gets its exact timing when it plays.
    yt = _YtMusic(video_id) if video_id and _YT_ID_RE.match(video_id) and not (run and run.synced_only) else None
    # Started now, alongside LRCLIB, so an exact (ATV) YT Music hit can win without a later round trip.
    yt_task = asyncio.create_task(_guarded(yt.fetch())) if yt else None
    started = asyncio.get_running_loop().time()
    try:
        if title and artist:
            # Search first: it sees every record of the song, so it can tell a timing copied onto
            # another cut's record (`_trusted_lengths`). The exact get, which cannot, runs only when
            # search finds nothing; the relaxed pass never runs it (it would repeat the strict pass).
            found = await _guarded(from_lrclib_search(client, title, artist, duration, relaxed=relaxed))
            if not found and not relaxed:
                found = await _guarded(from_lrclib(client, title, artist, duration))
            if found and synced_fits(timing_of(found), duration):
                return await _exact_yt(yt, yt_task, started) or found
            plain = plain_only(found)

        sources: list[Any] = []
        if yt and yt_task:  # first: an exact hit ranks best, and wins ties by list order
            sources.append(yt_task)
        if title and artist:
            clean, primary = lyric_title(title), _primary_artist_raw(artist)
            for provider in (lrcmux, netease):
                matches = _Matcher(title, artist, duration, relaxed)  # one each: it records the length it accepted
                sources.append(_matched(provider, client, clean, primary, matches))
        if sources:
            synced, later_plain = await _best_synced(sources, SYNCED_BUDGET, duration)
            if synced:
                return synced
            plain = plain or later_plain
    finally:
        if yt_task:
            yt_task.cancel()
    if plain:
        return plain

    if title and artist and not (run and run.synced_only):
        found = await _guarded(from_genius(client, title, artist, relaxed))
        if found:
            return found
        return await _guarded(from_azlyrics(client, title, artist))
    return None
