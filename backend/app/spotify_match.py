"""Pure matching of a source song (Spotify CSV row / YouTube playlist item) against YT Music candidates.

No network here: title cleaning, artist matching, version detection and scoring only.
"""
from __future__ import annotations

import csv
import io
import math
import re
import unicodedata
from urllib.parse import unquote_plus
from dataclasses import dataclass
from difflib import SequenceMatcher

from . import schemas as s

REVIEW_THRESHOLD = 0.7  # below this the review UI flags the row
LOCAL_REVIEW_THRESHOLD = 0.8  # local-file matches are glanced at unless near certain
STOP_THRESHOLD = 0.85  # a cascade strategy whose best candidate reaches this ends the search
UPGRADE_THRESHOLD = 0.85  # minimum score to swap a YouTube video for the official song


@dataclass(frozen=True)
class CsvRow:
    title: str
    artist: str
    album: str | None
    duration: float | None
    isrc: str | None = None
    # Artist text is a channel/uploader name, not a real credit (YouTube UGC items).
    loose_artist: bool = False
    # Spotify local file (spotify:local:...): usually a leak/unreleased/DJ edit that is not on streaming.
    local: bool = False


# Qualifiers that never change which recording it is.
_NEUTRAL = re.compile(
    r"\b(?:(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+(?:version|\d{4}))?|"
    r"radio\s+edit|single\s+version|album\s+version|original\s+mix|(?:explicit|clean)(?:\s+version)?|mono|stereo|"
    r"official\s+(?:music\s+)?(?:video|audio)|official|audio|lyrics?|lyric\s+video|hd|hq|cdq|lq|4k|"
    r"from\s+.+|with\s+.+|(?:feat|ft|featuring)\b\.?\s*.+|prod\.?\s+.+)\b",
    re.IGNORECASE,
)
_GROUP = re.compile(r"[\(\[（【]([^\)\]）】]*)[\)\]）】]")
_DASH_SUFFIX = re.compile(r"\s+[-–—]\s+(.+)$")
_FEAT_NAMES = re.compile(r"\b(?:feat|ft|featuring)\b\.?\s*(.+)", re.IGNORECASE)
_WITH_NAMES = re.compile(r"^\s*with\s+(.+)", re.IGNORECASE)  # only inside brackets: "Stay With Me" is a title
_SPLIT_ARTISTS = re.compile(r"\s*(?:,|;|&|\band\b|\bx\b|\bwith\b|/|\+)\s*", re.IGNORECASE)

# Versions that are a different recording than the studio song. Checked inside qualifiers
# ("(Live)", "- Remix"); the narrower `_STRONG` words also count in the bare title.
_VERSION_WORDS = {
    "live": r"live|en vivo|ao vivo|concert|unplugged|first take",
    "remix": r"remix|rmx|mix|edit|bootleg|flip|vip|rework|mashup",
    "sped_up": r"sped\s*up|speed\s*up|nightcore|8d",
    "slowed": r"slowed|reverb",
    "cover": r"cover|tribute|originally performed|made popular|in the style of|piano version|lullaby|music box",
    "karaoke": r"karaoke|カラオケ|backing track|minus one",
    "instrumental": r"instrumental|inst\.?|off vocal|acapella|a cappella",
    "acoustic": r"acoustic|stripped",
    "demo": r"demo|snippet|leak|unreleased|mixtape",
    "alt": r"version|ver\.?|extended|twin",
    "altered": r"\d{3}\s*hz|bass\s*boost(?:ed)?",  # re-processed audio: pitched to 432 Hz, bass boosted
}
_STRONG = {
    "live": r"live (?:at|from|in|on)|en vivo|ao vivo",
    "remix": r"remix|rmx|mashup",
    "sped_up": r"sped\s*up|nightcore|8d\s+audio",
    "slowed": r"slowed",
    "cover": r"cover|originally performed|made popular",
    "karaoke": r"karaoke|カラオケ",
    "instrumental": r"instrumental",
    "demo": r"snippet|leak|unreleased|mixtape",
    "altered": r"\d{3}\s*hz|bass\s*boost(?:ed)?",
}
_RX = lambda words: {k: re.compile(rf"(?<!\w)(?:{v})(?!\w)", re.IGNORECASE) for k, v in words.items()}  # noqa: E731
_VERSION_RX, _STRONG_RX = _RX(_VERSION_WORDS), _RX(_STRONG)
_NEUTRAL_VERSION = re.compile(
    r"radio edit|original mix|single version|album version|(?:explicit|clean) version|remaster(?:ed)?(?: version)?", re.IGNORECASE
)
# Artist fields that mark a cover act.
_COVER_ARTIST = re.compile(
    r"karaoke|tribute|revival|cover|string quartet|lullaby|music box|piano|hit crew|the muses|instrumental|8d|nightcore",
    re.IGNORECASE,
)


# Videos that use a song's name without being the song.
_JUNK = re.compile(
    r"type\s*beat|reaction|reacts?\b|reviews?\b|tutorial|how to|free beat|beat for sale|instrumental|"
    r"\bremake\b|guitar lesson|drum cover|full album|\bplaylist\b",
    re.IGNORECASE,
)


_SEQUEL_NUM = re.compile(r"\b(?:\d{1,2}|ii|iii|iv|v|vi)\b")


def _sequel_numbers(title: str) -> set[str]:
    """Standalone numbers in a cleaned title ("Sasuke 2", "Pt. II"): a different song when unmatched."""
    return set(_SEQUEL_NUM.findall(normalize(clean_title(title))))


def normalize(text: str) -> str:
    """Lowercase, strip accents (keep non-Latin letters), punctuation to spaces."""
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    text = re.sub(r"[^\w\s]", " ", text.replace("&", " and ")).replace("_", " ")
    text = re.sub(r"\bver\b", "version", text)
    return " ".join(text.split())


def _qualifiers(title: str) -> tuple[str, list[str]]:
    """Split "Song (Remix) - 2011 Remaster" into ("Song", ["Remix", "2011 Remaster"])."""
    quals = [m.strip() for m in _GROUP.findall(title)]
    base = _GROUP.sub(" ", title)
    dash = _DASH_SUFFIX.search(base)
    if dash:
        quals.append(dash.group(1).strip())
        base = base[: dash.start()]
    return " ".join(base.split()), [q for q in quals if q]


def clean_title(title: str) -> str:
    """Title without neutral qualifiers (remaster, radio edit, feat. X); version qualifiers stay."""
    base, quals = _qualifiers(title)
    # A qualifier with no word left is dropped: "Song - From \"Movie!\"" leaves only '!"'.
    kept = [k for k in (_NEUTRAL.sub("", q).strip(" -;,.") for q in quals) if re.search(r"\w", k)]
    base = re.sub(r"\s+\b(?:feat|ft|featuring)\b\.?\s.*$", "", base, flags=re.IGNORECASE)
    return " ".join([base.strip(), *kept]).strip() or title.strip()


def featured_artists(title: str) -> list[str]:
    """Artists credited in the title: "(feat. A & B)", "(with C)"."""
    out: list[str] = []
    groups = _GROUP.findall(title)
    for chunk in [*groups, _GROUP.sub(" ", title)]:
        m = _FEAT_NAMES.search(chunk) or (_WITH_NAMES.match(chunk) if chunk in groups else None)
        if m:
            out += [a for a in _SPLIT_ARTISTS.split(_GROUP.sub("", m.group(1))) if a.strip()]
    return list(dict.fromkeys(a.strip(" )]") for a in out))


def version_flags(text: str) -> set[str]:
    """Kinds of alternate version a title marks: live, remix, sped_up, slowed, cover, karaoke, ..."""
    base, quals = _qualifiers(_NEUTRAL_VERSION.sub(" ", text))
    qual = " | ".join(quals)
    return {k for k, rx in _VERSION_RX.items() if rx.search(qual)} | {k for k, rx in _STRONG_RX.items() if rx.search(base)}


def split_artists(artist: str) -> list[str]:
    return [a for a in (normalize(x) for x in _SPLIT_ARTISTS.split(artist or "")) if a]


def credited_artists(artist: str) -> list[str]:
    """Exportify joins artists with a bare "," (or ";"); a comma plus space is part of a name
    ("Tyler, The Creator", "Earth, Wind & Fire")."""
    return [p.strip() for p in re.split(r";|,(?!\s)", artist or "") if p.strip()]


def primary_artist(artist: str) -> str:
    parts = credited_artists(artist)
    return parts[0] if parts else ""


def _contains(hay: str, needle: str) -> bool:
    return bool(needle) and re.search(rf"(?<!\w){re.escape(needle)}(?!\w)", hay) is not None


def artist_match(row_artists: str, cand_artist: str) -> float:
    """1.0 when any candidate artist appears (whole words) in the row's credits; fuzzy partial otherwise."""
    hay = normalize(row_artists)
    cands = split_artists(cand_artist)
    if not hay or not cands:
        return 0.0
    if _contains(hay, normalize(cand_artist)) or any(_contains(hay, c) for c in cands if len(c) > 2):
        return 1.0
    rows = split_artists(row_artists) or [hay]
    best = max(SequenceMatcher(None, a, b).ratio() for a in rows for b in cands)
    return best * 0.6 if best < 0.85 else 0.9  # "Billie Elish" vs "Billie Eilish" is close but suspect


def _title_variants(title: str) -> list[str]:
    """Cleaned title plus alternate-language halves: "紅蓮華 - Gurenge", "Racing Into the Night (Yoru ni Kakeru)"."""
    clean = normalize(clean_title(title))
    base, quals = _qualifiers(title)
    out = [clean]
    if not version_flags(title):
        out += [normalize(base), *(normalize(q) for q in quals if not _NEUTRAL.search(q))]
    return [v for v in dict.fromkeys(out) if v]


def title_similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    seq = SequenceMatcher(None, a, b).ratio()
    ta, tb = set(a.split()), set(b.split())
    jac = len(ta & tb) / len(ta | tb)
    return max(seq, jac)


def score_parts(row: CsvRow, track: s.Track) -> tuple[float, float, float | None]:
    """(title similarity, artist match, duration delta in s or None)."""
    row_titles = _title_variants(row.title)
    cand_title = _without_artist(track.title, row.artist) if row.local and row.artist else track.title
    cand_titles = _title_variants(cand_title)
    credits = ", ".join([row.artist, *featured_artists(row.title)])
    artist = artist_match(credits, track.artist) if not row.loose_artist else 0.0
    cand_names = [normalize(track.artist), *split_artists(track.artist)]
    if artist < 1.0:  # "Johnny Cash Hurt": the candidate's artist inside the source title
        joined = normalize(row.title)
        for name in cand_names:
            if len(name) > 2 and _contains(joined, name):
                artist = 1.0
                rest = re.sub(rf"^(?:by\s+)?|(?:\s+by)?$", "", " ".join(joined.replace(name, " ").split()))
                # "Let's Groove - Earth Wind and Fire" was split backwards: the real title is in `row.artist`.
                row_titles.append(rest or normalize(row.artist))
                break
    if row.local and row.artist and artist < 1.0:  # leaks: the artist is in the upload's title or channel
        hay = normalize(f"{track.artist} {track.title}")
        if any(_contains(hay, normalize(a)) for a in credited_artists(row.artist) if len(normalize(a)) > 2):
            artist = 1.0
    if track.source != "ytmusic" and not row.local and not row.loose_artist and row.artist and artist < 1.0:
        # "J.Cole Change" by channel "Kal": the credited artist is in the upload's title, not its artist field.
        hay = normalize(track.title)
        if any(len(n) > 2 and _contains(hay, n) for n in (normalize(a) for a in credited_artists(row.artist))):
            artist = 1.0
            cand_titles += _title_variants(_without_artist(track.title, row.artist, loose=True))
    if row.loose_artist and artist < 1.0:
        artist = max(artist_match(row.artist, track.artist) * 0.8, 0.0)
    title = max((title_similarity(a, b) for a in row_titles for b in cand_titles), default=0.0)
    delta = abs(row.duration - track.duration) if row.duration and track.duration else None
    return title, artist, delta


def score_match(row: CsvRow, track: s.Track) -> float:
    """0..1: title (0.5), artist (0.3), duration (0.2), times penalties for versions/covers/length."""
    return round(min(max(_raw_score(row, track), 0.0), 1.0), 3)


def _raw_score(row: CsvRow, track: s.Track) -> float:
    """Unclamped score: bonuses can push two good listings past 1.0, and ranking still tells them apart."""
    title, artist, delta = score_parts(row, track)
    if delta is None:
        dur = 0.5
    elif delta <= 3:
        dur = 1.0
    elif delta <= 10:
        dur = 0.7
    elif delta <= 30:
        dur = 0.7 - 0.5 * (delta - 10) / 20
    else:
        dur = 0.0
    score = 0.5 * title + 0.3 * artist + 0.2 * dur
    if title < 0.8:
        score = min(score, 0.3 + 0.6 * title)  # right artist, different song
    if artist < 0.5 and not row.loose_artist:
        score = min(score, 0.65)  # same title by someone else: a cover or a different song
    credits = [normalize(a) for a in [*credited_artists(row.artist), *featured_artists(row.title)]]
    named = normalize(f"{track.artist} {track.title}")
    if not row.loose_artist and len(set(credits)) > 1 and not all(_contains(named, c) for c in credits if c):
        score *= 0.97  # prefer the listing that credits every artist ("Levitating (feat. DaBaby)")
    if delta is not None and delta > 30:
        score *= 0.6  # a different recording or a video with long intro/outro
    src_flags = version_flags(row.title)
    extra = version_flags(track.title) | version_flags(track.original_title)
    extra -= src_flags
    if row.local:
        extra -= {"demo"}  # a leak/snippet upload is what a local file usually is
    if extra - {"alt"}:
        score *= 0.65
    elif "alt" in extra:
        score *= 0.9
    if (src_flags - {"alt"}) - version_flags(track.title) - version_flags(track.original_title):
        score *= 0.8  # the source is a remix/live take and this is not
    if _COVER_ARTIST.search(track.artist) and not _COVER_ARTIST.search(row.artist):
        score *= 0.6
    if row.album and track.album and normalize(clean_title(row.album)) == normalize(clean_title(track.album)):
        score += 0.05
    if _JUNK.search(f"{track.title} {track.original_title}") and not _JUNK.search(row.title):
        score *= 0.4
    if _sequel_numbers(track.title) - _sequel_numbers(row.title):
        score *= 0.6  # "Sasuke 2" is not "Sasuke"
    if track.source != "ytmusic" and not row.local:
        score *= 0.95  # prefer the official song over an upload of it
    return score


_TOP_TIER = 99


def quality_tier(track: s.Track) -> int:
    """Coarse popularity tie-break, never a score: official songs on top, uploads by order of magnitude
    of views (2 and 8 views are the same tier; unknown or no views is the lowest)."""
    if track.source == "ytmusic":
        return _TOP_TIER
    views = track.views or 0
    return min(int(math.log10(views)), _TOP_TIER - 1) if views > 0 else 0


def rank(row: CsvRow, candidates: list[s.Track]) -> list[tuple[s.Track, float]]:
    # Exact score ties go to the more popular listing, so identical-score junk does not crowd it out.
    ranked = sorted(candidates, key=lambda t: (_raw_score(row, t), quality_tier(t)), reverse=True)
    return [(t, score_match(row, t)) for t in ranked]


def upgrade_confidence(item: CsvRow, song: s.Track) -> float:
    """Confidence that official `song` is the same recording as YouTube video `item`; 0 when not.

    Music videos run long (intros, outros, skits): a video more than 5 s longer is still the song when
    title and artist agree strongly, at lower confidence. A song longer than the video is not accepted.
    """
    if version_flags(song.title) - version_flags(item.title) - {"alt"}:
        return 0.0
    if "alt" in version_flags(song.title) - version_flags(item.title):
        return 0.0
    title, artist, delta = score_parts(item, song)
    if title < 0.85 or artist < 1.0 or delta is None:
        return 0.0
    if delta <= 5:
        return round(0.6 + 0.4 * title, 3)
    longer_video = (item.duration or 0) > song.duration
    if longer_video and delta <= 90 and title >= 0.95:
        return round(0.85 + 0.05 * (1 - delta / 90), 3)
    return 0.0


def has_own_version(title: str) -> bool:
    """A YouTube item that is a live take/remix/cover/etc.: never swapped for the studio song."""
    return bool(version_flags(title) - {"alt"})


_EXT = re.compile(r"\.(?:mp3|m4a|wav|flac|aac|ogg|opus|aiff?|wma|mp4)$", re.IGNORECASE)
_TRACK_NO = re.compile(r"^(?:\d{1,3}\s*[.\-_)]\s*|0\d\s+)(?=\S)")
_ARTIST_TITLE = re.compile(r"\s+[-–—]\s+")
_URI_COLUMNS = ("track uri", "spotify uri", "uri", "spotify id", "track id", "spotify track uri")


def clean_local_title(title: str) -> str:
    """File-name noise off a local title: extension, track number, underscores. Tags such as
    "[cdq]" / "(snippet)" stay: they are evidence for scoring (and neutral ones drop out of queries)."""
    title = " ".join(unquote_plus(title).replace("_", " ").split())
    title = _EXT.sub("", title).strip()
    title = _TRACK_NO.sub("", title).strip()
    return title


def _without_artist(title: str, artist: str, loose: bool = False) -> str:
    """Candidate title without the row's artist ("Lil Uzi Vert - Sasuke (Leak)" -> "Sasuke (Leak)").
    `loose` also matches the name with other punctuation/spacing ("J.Cole Change" for "J. Cole")."""
    sep = r"\s*(?:[-–—:|]\s*|(?:x|&|,)\s*)?"
    for name in credited_artists(artist):
        rx = rf"(?<!\w){re.escape(name)}(?!\w){sep}"
        stripped = re.sub(rx, "", title, count=1, flags=re.IGNORECASE).strip(" -–—:|")
        words = normalize(name).split()
        if loose and stripped == title and words:
            rx = rf"(?<!\w){r'[\W_]*'.join(map(re.escape, words))}(?!\w){sep}"
            stripped = re.sub(rx, "", title, count=1, flags=re.IGNORECASE).strip(" -–—:|")
        if stripped and stripped != title:
            title = stripped
    return title


def parse_local_uri(uri: str) -> tuple[str, str, str, float | None] | None:
    """spotify:local:<artist>:<album>:<title>:<seconds> -> (artist, album, title, seconds); None for other URIs.
    Fields are URL-encoded with "+" for spaces and cannot hold a bare ":"; extra colons join the title."""
    if not uri.lower().startswith("spotify:local:"):
        return None
    parts = uri.split(":")[2:]
    secs: float | None = None
    if len(parts) >= 2 and re.fullmatch(r"-?\d+", parts[-1]):
        secs = float(parts.pop())
        secs = secs if secs > 0 else None
    parts += [""] * (3 - len(parts))
    artist, album, title = unquote_plus(parts[0]), unquote_plus(parts[1]), unquote_plus(":".join(parts[2:]))
    return artist.strip(), album.strip(), title.strip(), secs


def local_row(title: str, artist: str, album: str, duration: float | None) -> CsvRow:
    """Row for a local file from (already decoded) fields; splits "Artist - Title" when the artist is blank."""
    title = clean_local_title(title)
    artist = " ".join(artist.split())
    if artist and title.lower().startswith(artist.lower() + " - "):
        title = title[len(artist) + 3:].strip()
    elif not artist:
        parts = _ARTIST_TITLE.split(title, maxsplit=1)
        if len(parts) == 2 and parts[0].strip() and parts[1].strip():
            artist, title = parts[0].strip(), parts[1].strip()
    return CsvRow(title, artist, album or None, duration, local=True, loose_artist=not artist)


def local_usable(row: CsvRow) -> bool:
    return bool(normalize(clean_title(row.title)))


def parse_exportify(raw: bytes) -> list[CsvRow]:
    """Read an Exportify CSV (headers matched case-insensitively)."""
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig", errors="replace")))
    rows: list[CsvRow] = []
    for rec in reader:
        low = {(k or "").strip().lower(): (v or "").strip() for k, v in rec.items()}
        title = low.get("track name") or low.get("title") or low.get("name") or ""
        artist = low.get("artist name(s)") or low.get("artist name") or low.get("artists") or low.get("artist") or ""
        ms = low.get("duration (ms)") or low.get("track duration (ms)") or low.get("duration_ms") or ""
        uri = next((low[c] for c in _URI_COLUMNS if low.get(c, "").lower().startswith("spotify:local:")), "")
        local = parse_local_uri(uri) if uri else None
        if local:
            u_artist, u_album, u_title, u_secs = local
            rows.append(local_row(
                title or u_title, artist or u_artist, low.get("album name") or low.get("album") or u_album,
                int(ms) / 1000 if ms.isdigit() and int(ms) else u_secs,
            ))
            continue
        if not title:
            continue
        isrc = re.sub(r"[^A-Za-z0-9]", "", low.get("isrc") or "").upper()
        rows.append(
            CsvRow(
                title=title,
                artist=artist,
                album=low.get("album name") or low.get("album") or None,
                duration=int(ms) / 1000 if ms.isdigit() else None,
                isrc=isrc if len(isrc) == 12 else None,
            )
        )
    return rows


def query_for(row: CsvRow, all_artists: bool = False) -> str:
    title = clean_title(row.title)
    if row.loose_artist:
        return title
    feat = " ".join(a for a in featured_artists(row.title) if not _contains(normalize(row.artist), normalize(a)))
    artist = " ".join(credited_artists(row.artist)) if all_artists else primary_artist(row.artist)
    return " ".join(f"{title} {artist} {'' if all_artists else feat}".split())


def cache_key(row: CsvRow, mode: str) -> str:
    bucket = round(row.duration / 5) if row.duration else "x"
    return f"import-match:v2:{mode}{':local' if row.local else ''}:{normalize(clean_title(row.title))}|{normalize(row.artist)}|{bucket}|{row.isrc or ''}"
