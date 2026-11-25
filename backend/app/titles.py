"""Pure title/channel cleaning and label detection for messy YouTube metadata."""
from __future__ import annotations

import re
import unicodedata
from functools import lru_cache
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


# Latin letters NFKD does not decompose; ASCII folding used to drop them.
_LATIN_FOLD = str.maketrans({"ø": "o", "æ": "ae", "œ": "oe", "ß": "ss", "đ": "d", "ð": "d", "ł": "l", "þ": "th", "ı": "i"})


@lru_cache(maxsize=65536)
def fold_text(text: str) -> str:
    """Lowercase, accents stripped from Latin letters ("Beyoncé" -> "beyonce", "MØ" -> "mo"),
    letters, digits and marks of every other script kept as they are ("Привет", "夜に駆ける"),
    and any other non-ASCII character dropped. Text in Latin script folds as the old ASCII-only
    `encode("ascii", "ignore")` did, so its keys do not change, except for the letters in `_LATIN_FOLD`
    ("MØ" was "m", now "mo"). Keys of names in other scripts do change: they used to fold to nothing
    and now keep their letters ("Мумий Тролль" -> "мумийтролль")."""
    if text.isascii():
        return text.lower()
    decomposed = unicodedata.normalize("NFKD", text.replace("µ", "")).lower().translate(_LATIN_FOLD)
    out: list[str] = []
    keep_marks = False  # marks belong to the letter before them
    for ch in decomposed:
        if unicodedata.category(ch)[0] == "M":
            if keep_marks:
                out.append(ch)
        elif ch < "\x80":
            out.append(ch)
            keep_marks = False
        else:
            keep_marks = _other_script(ch)
            if keep_marks:
                out.append(ch)
    return unicodedata.normalize("NFC", "".join(out))


def _other_script(ch: str) -> bool:
    """A letter or decimal digit of a script other than Latin ("я", "夜", "ー", "٣"). Latin letters
    NFKD cannot reduce to ASCII, spacing modifiers and symbols like "❶" stay dropped, as before."""
    cat = unicodedata.category(ch)
    if cat == "Lm":
        return ch >= "\u0370"  # "ー", "々" spell words; "ʼ", "ˇ" are marks of Latin spelling
    return (cat[0] == "L" or cat == "Nd") and not unicodedata.name(ch, "").startswith("LATIN ")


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


# Everything from the first featured/joined artist on: "Lil Wayne ft. Drake", "A & B", "A x B", "A, B",
# "A / B". A spaced slash always splits; an unspaced one is handled in `primary_artist` ("AC/DC" is one
# band, "Jay-Z/Kanye West" is two). " x " splits only with a name after it ("Lil Nas X").
_FEATURED_RE = re.compile(r"\s*[\(\[]?\s*\b(?:feat|ft|featuring)\b\.?.*$|\s*(?:,|&|\s/\s|\s[x×]\s).*$", re.IGNORECASE)


# Single acts whose names contain a separator that would otherwise split them.
_JOINED_NAMES = (
    "Tyler, The Creator", "Earth, Wind & Fire", "Crosby, Stills, Nash & Young", "Crosby, Stills & Nash",
    "Emerson, Lake & Palmer", "Peter, Paul and Mary", "Blood, Sweat & Tears", "Black Country, New Road",
    "Simon & Garfunkel", "Hall & Oates", "Daryl Hall & John Oates", "Chloe x Halle", "Mumford & Sons",
    "Iron & Wine", "Belle & Sebastian", "Of Monsters and Men", "Bob Marley & The Wailers",
    "Florence + The Machine", "Coheed and Cambria", "Lil Nas X", "Rich Brian", "Sam & Dave",
    "Ashford & Simpson", "Brooks & Dunn", "Big & Rich", "Dan + Shay", "Marina & The Diamonds",
    "Chase & Status", "Above & Beyond", "Angus & Julia Stone", "Matt and Kim", "Sly & Robbie",
    "Siouxsie and the Banshees",
)
# Where a name ends: the end, or the next separator.
_NAME_END = r"(?=$|\s*[,&/;(\[]|\s(?:feat|ft|featuring|x|×|and)\b)"
_AND = r"\s(?:&|and|\+)\s"  # "&", "and" and "+" are one join: "Simon and Garfunkel", "Florence & The Machine"
_JOINED_RE = re.compile(
    r"^(?:" + "|".join(_AND.join(map(re.escape, re.split(_AND, n))) for n in _JOINED_NAMES) + r")" + _NAME_END,
    re.IGNORECASE,
)
# "Kool & the Gang", "Sly & the Family Stone": "& the ..." names one band, not two artists.
_AND_THE_RE = re.compile(r"^[^,&/]+?\s&\s[Tt]he\s[^,&/(\[]+?" + _NAME_END)
# "Years & Years": the same name twice is one act.
_REPEAT_RE = re.compile(r"^([^,&/]+?)" + _AND + r"\1" + _NAME_END, re.IGNORECASE)


def joined_name(text: str) -> re.Match[str] | None:
    """The single act at the start of a credit whose name holds a separator ("Simon & Garfunkel",
    "Tyler, The Creator", "Years & Years"), or None."""
    return _JOINED_RE.match(text) or _REPEAT_RE.match(text) or _AND_THE_RE.match(text)


def primary_artist(artist: str | None) -> str:
    """The first credited artist with featured/joined artists removed."""
    text = _SPACE_RE.sub(" ", artist or "").strip()
    m = joined_name(text)
    if m:
        return m.group(0).strip()
    first = _FEATURED_RE.sub("", text).strip(" -–—|·•:,") or text
    # An unspaced slash joins two artists when either name has a space in it ("Jay-Z/Kanye West");
    # short one-word halves are one name ("AC/DC").
    head, slash, tail = first.partition("/")
    if slash and head.strip() and (" " in head.strip() or " " in tail.split("/")[0].strip()):
        return head.strip()
    return first


def _rx(*words: str) -> re.Pattern[str]:
    return re.compile(r"\b(?:" + "|".join(words) + r")\b", re.IGNORECASE)


_RX_OFFICIAL = _rx("official")
_RX_MIXTAPE = _rx("mixtape", "full tape")
# "live" only where it marks a performance: "(Live)", "[Live at MSG]", "- Live", "Live at/from/in ...",
# "Live Session", "Live Aid", "Live Wembley 1986", or after the song name at the end of a title part
# ("Song live", "Song Live!", "Song live 1999 HD", "Song Live - Remaster"). "Live and Let Die", "Live
# Forever" and "Live Wire" start a song name with the verb; "Let Me Live" and "Long Live" end one.
_RX_LIVE = re.compile(
    r"[\(\[\{][^\)\]\}]*\blive\b[^\)\]\}]*[\)\]\}]|[-–—|:]\s*live\s*$|\blive\s*@"
    r"|\blive\s+(?:at|from|in|on|session|sessions|performance|version|concert|show|set|stream|acoustic|remix"
    r"|cover|leak|aid|lounge|hd|full|tour|festival|recording)\b"
    r"|\blive\s+(?:[a-z']+\s+)?(?:19|20)\d\d\b"
    r"|(?<=\w)(?<!\bto)(?<!\bme)(?<!\bi)(?<!\bwe)(?<!\byou)(?<!\bthey)(?<!\blong)(?<!\blet)(?<!\bcan)"
    r"(?<!\bwill)(?<!\bmust)(?<!\bwanna)(?<!\bgonna)\s+live(?:\s*!+|\s+hd)*\s*(?=$|\s[-–—|]\s|[\(\[])",
    re.IGNORECASE,
)
# Upper-case "LIVE" in a title that is not all capitals marks a performance ("Song LIVE 2016").
_RX_LIVE_CAPS = re.compile(r"\bLIVE\b")
_RX_REMIX = _rx("remix", "rmx")
_RX_SPED = _rx(r"sped[\s-]*up", r"speed[\s-]*up", "nightcore")
# "reverb" only as a version qualifier: "slowed + reverb", "(Reverb)", "& reverb", "8D reverb", "| reverb",
# or after the song name at the end of a title part ("Song reverb", "Artist - Song Reverb Remix").
# "Reverb Park" is a name, and so is "Artist - Reverb": in a raw video title a dash suffix can be the
# song itself.
_RX_SLOWED = re.compile(
    r"\bslowed\b|[\(\[\{][^\)\]\}]*\breverb\b|(?:[+&|]|\band|\b8d)\s*reverb\b"
    r"|(?<=\w)\s+reverb(?:\s+(?:remix|edit|version|mix))?\s*(?=$|\s[-–—|]\s|[\(\[])",
    re.IGNORECASE,
)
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
    if _RX_LIVE.search(title) or (_RX_LIVE_CAPS.search(title) and title != title.upper()):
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
