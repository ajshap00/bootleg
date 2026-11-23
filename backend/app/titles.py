"""Pure title/channel cleaning and label detection for messy YouTube metadata."""
from __future__ import annotations

import re
from typing import get_args

from .schemas import Label

# A bracket group is noise when every word is a noise word and it holds at least one
# "marker" word. "(feat. X)", "(Remastered 2009)", "(Prod. by X)" are therefore kept.
_NOISE_WORDS = {
    "official", "music", "video", "audio", "lyrics", "lyric", "visualizer", "visualiser",
    "hd", "hq", "4k", "8k", "1080p", "720p", "uhd", "explicit", "full", "song", "clip",
    "videoclip", "oficial", "officiel", "mv", "m/v", "with", "on", "screen", "and", "hd+",
    "wshh", "exclusive", "new", "version",
}
_MARKER_WORDS = _NOISE_WORDS - {"music", "with", "on", "screen", "and", "new", "full", "song", "version"}
_BRACKET_RE = re.compile(r"[\(\[\{（【『「]([^\(\)\[\]\{\}（）【】『』「」]*)[\)\]\}）】』」]")
_TRAILING_NOISE_RE = re.compile(
    r"[\s\-–—:|,]*\b(?:official\s+(?:music\s+)?(?:video|audio|lyric\s+video|visuali[sz]er)"
    r"|lyric\s+video|lyrics|visuali[sz]er|hd|hq|4k|music\s+video)\s*$",
    re.IGNORECASE,
)
_PIPE_RE = re.compile(r"\s*[|｜].*$")
_EMOJI_RE = re.compile("[\U0001F000-\U0001FAFF☀-➿⬀-⯿‍️⁣]+")
_DASH_SPLIT_RE = re.compile(r"\s+[-–—−]\s+|\s*[–—]\s*")
_SPACE_RE = re.compile(r"\s+")
_QUOTES = "\"'“”‘’`"


def _bracket_is_noise(content: str) -> bool:
    words = re.findall(r"[a-z0-9+/]+", content.lower())
    return bool(words) and all(w in _NOISE_WORDS for w in words) and any(w in _MARKER_WORDS for w in words)


def _strip_noise(text: str) -> str:
    text = _EMOJI_RE.sub(" ", text)
    text = _BRACKET_RE.sub(lambda m: " " if _bracket_is_noise(m.group(1)) else m.group(0), text)
    text = _PIPE_RE.sub("", text)
    prev = None
    while prev != text:  # trailing noise can stack: "Song HD Official Video"
        prev = text
        text = _TRAILING_NOISE_RE.sub("", text)
    return _SPACE_RE.sub(" ", text).strip(" -–—|·•:,")


def clean_channel(channel: str | None) -> str:
    """Strip ` - Topic` and VEVO from a channel name ("LilWayneVEVO" -> "Lil Wayne")."""
    name = (channel or "").strip()
    name = re.sub(r"\s*-\s*Topic\s*$", "", name, flags=re.IGNORECASE)
    without_vevo = re.sub(r"\s*VEVO\s*$", "", name, flags=re.IGNORECASE)
    if without_vevo != name:
        name = without_vevo
        if " " not in name:
            name = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name)
    return _SPACE_RE.sub(" ", name).strip()


def _unquote(text: str) -> str:
    text = text.strip()
    if len(text) > 1 and text[0] in _QUOTES and text[-1] in _QUOTES:
        text = text[1:-1]
    return text.strip()


def clean_title(raw: str, channel: str | None = None) -> tuple[str, str]:
    """Return (title, artist). Splits "Artist - Title"; falls back to the channel name."""
    text = _strip_noise(raw or "")
    artist = ""
    title = text
    parts = _DASH_SPLIT_RE.split(text, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        artist = _unquote(parts[0])
        title = _unquote(_strip_noise(parts[1]))
    if not artist:
        artist = clean_channel(channel)
        title = _unquote(title)
    return title or (raw or "").strip(), artist


# Everything from the first featured/joined artist on: "Lil Wayne ft. Drake", "A & B", "A x B", "A, B", "A/B".
_FEATURED_RE = re.compile(r"\s*[\(\[]?\s*\b(?:feat|ft|featuring)\b\.?.*$|\s*(?:,|&|/|\s[x×]\s).*$", re.IGNORECASE)


# Single acts whose names contain a separator that would otherwise split them.
_JOINED_NAMES = (
    "Tyler, The Creator", "Earth, Wind & Fire", "Crosby, Stills, Nash & Young", "Crosby, Stills & Nash",
    "Emerson, Lake & Palmer", "Peter, Paul and Mary", "Blood, Sweat & Tears", "Black Country, New Road",
    "Simon & Garfunkel", "Hall & Oates", "Daryl Hall & John Oates", "Chloe x Halle", "Mumford & Sons",
    "Iron & Wine", "Belle & Sebastian", "Of Monsters and Men", "Bob Marley & The Wailers",
    "Florence + The Machine", "Coheed and Cambria", "Lil Nas X", "Rich Brian", "Sam & Dave",
    "Ashford & Simpson", "Brooks & Dunn", "Big & Rich", "Dan + Shay", "Marina & The Diamonds",
)
_JOINED_RE = re.compile(r"^(?:" + "|".join(re.escape(n) for n in _JOINED_NAMES) + r")(?=$|\s*[,&/(\[]|\s(?:feat|ft|featuring|x|×)\b)", re.IGNORECASE)
# "Kool & the Gang", "Sly & the Family Stone": "& the ..." names one band, not two artists.
_AND_THE_RE = re.compile(r"^[^,&/]+?\s&\s[Tt]he\s[^,&/(\[]+")


def primary_artist(artist: str | None) -> str:
    """The first credited artist with featured/joined artists removed."""
    text = _SPACE_RE.sub(" ", artist or "").strip()
    m = _JOINED_RE.match(text) or _AND_THE_RE.match(text)
    if m:
        return m.group(0).strip()
    return _FEATURED_RE.sub("", text).strip(" -–—|·•:,") or text


def _rx(*words: str) -> re.Pattern[str]:
    return re.compile(r"\b(?:" + "|".join(words) + r")\b", re.IGNORECASE)


_RX_OFFICIAL = _rx("official")
_RX_MIXTAPE = _rx("mixtape", "full tape")
_RX_LIVE = _rx("live")
_RX_REMIX = _rx("remix", "rmx")
_RX_SPED = _rx(r"sped[\s-]*up", r"speed[\s-]*up", "nightcore")
_RX_SLOWED = _rx("slowed", "reverb")
_RX_FAN = _rx(r"fan[\s-]*made", r"unreleased edit", r"ai[\s-]*(?:cover|generated|version|remake)")
_RX_AI = re.compile(r"\bAI\b")  # case-sensitive: "Ai" is a common name
_RX_LEAK = _rx(r"leak(?:ed)?", "unreleased", "snippet", "cdq")
_RX_TIMESTAMP_LINE = re.compile(
    r"^\W*(?:\d{1,2}:)?\d{1,3}:\d{2}\b|\b(?:\d{1,2}:)?\d{1,3}:\d{2}\W*$", re.MULTILINE
)

LABEL_ORDER: tuple[str, ...] = get_args(Label)


def detect_labels(
    title: str,
    channel: str | None,
    description: str | None,
    duration: float | None,
    is_ytmusic_song: bool,
) -> list[Label]:
    channel = channel or ""
    description = description or ""
    found: set[str] = set()
    if (
        is_ytmusic_song
        or re.search(r"-\s*topic\s*$", channel, re.IGNORECASE)
        or re.search(r"vevo\s*$", channel, re.IGNORECASE)
        or _RX_OFFICIAL.search(title)
    ):
        found.add("official")
    tracklist = len(_RX_TIMESTAMP_LINE.findall(description)) >= 3
    if _RX_MIXTAPE.search(title) or ((duration or 0) > 20 * 60 and tracklist):
        found.add("mixtape")
    if _RX_LIVE.search(title):
        found.add("live")
    if _RX_REMIX.search(title):
        found.add("remix")
    if _RX_SPED.search(title):
        found.add("sped_up")
    if _RX_SLOWED.search(title):
        found.add("slowed")
    if _RX_FAN.search(title) or _RX_AI.search(title):
        found.add("fan_made")
    if _RX_LEAK.search(title):
        found.add("leak")
    return [label for label in LABEL_ORDER if label in found]  # type: ignore[misc]
