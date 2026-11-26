"""Canonical genres: a tree (each genre has at most one parent), aliases, and the whitelist that turns
raw tags (Last.fm track / artist tags, MusicBrainz artist genres) into canonical genre ids.

A tag maps to a genre only through this module: `canonical(tag)` normalizes it (lowercase, accents
dropped, "-" "_" "/" as spaces, "r & b" as "r&b", apostrophes and dots dropped, spaces collapsed),
then looks it up as a genre id, then as an alias, then by its longest trailing words that are one
("experimental hip hop" -> hip hop, "funk rock" -> rock). Anything else (seen live, favorites,
female vocalists, 2010s, moods, artist names) maps to None and is ignored.

Ids are in normalized form ("synth pop", "dance pop", "k pop"). Top-level genres have no parent.
"""
from __future__ import annotations

import re
import unicodedata
from functools import lru_cache

# parent -> children. A child listed here may itself be a parent further down.
_TREE: dict[str, list[str]] = {
    "hip hop": [
        "trap", "pop rap", "east coast hip hop", "west coast hip hop", "southern hip hop", "conscious hip hop",
        "boom bap", "drill", "cloud rap", "rage", "plugg", "jazz rap", "alternative hip hop", "gangsta rap",
        "emo rap", "hardcore hip hop", "underground hip hop", "experimental hip hop", "horrorcore",
        "lo fi hip hop", "instrumental hip hop", "uk hip hop", "grime", "melodic rap", "christian hip hop",
    ],
    "trap": ["trap metal"],
    "drill": ["uk drill", "chicago drill", "ny drill"],
    "southern hip hop": ["crunk", "memphis rap", "bounce"],
    "west coast hip hop": ["g funk", "hyphy"],
    "r&b": ["contemporary r&b", "alternative r&b", "neo soul", "90s r&b", "new jack swing", "hip hop soul",
            "quiet storm"],
    "soul": ["smooth soul", "motown", "psychedelic soul", "blue eyed soul", "northern soul", "southern soul",
             "pop soul"],
    "funk": ["disco", "p funk"],
    "pop": ["dance pop", "indie pop", "synth pop", "electropop", "teen pop", "art pop", "alternative pop",
            "bedroom pop", "dream pop", "k pop", "j pop", "europop", "hyperpop", "folk pop", "chamber pop",
            "baroque pop", "c pop", "v pop"],
    "rock": ["alternative rock", "indie rock", "hard rock", "soft rock", "classic rock", "pop rock", "punk",
             "grunge", "post grunge", "progressive rock", "psychedelic rock", "garage rock", "glam rock",
             "folk rock", "blues rock", "southern rock", "heartland rock", "new wave", "shoegaze", "post rock",
             "math rock", "rock and roll", "stoner rock", "experimental rock", "j rock", "power pop", "emo",
             "rap rock", "piano rock", "aor"],
    "punk": ["pop punk", "hardcore punk", "post punk", "skate punk", "melodic hardcore"],
    "metal": ["heavy metal", "alternative metal", "nu metal", "metalcore", "death metal", "black metal",
              "thrash metal", "doom metal", "progressive metal", "industrial metal", "glam metal", "power metal",
              "stoner metal", "deathcore", "djent", "symphonic metal"],
    "electronic": ["house", "techno", "trance", "drum and bass", "dubstep", "edm", "hardstyle", "hardcore techno",
                   "ambient", "electronica", "future bass", "synthwave", "chillwave", "electro", "idm",
                   "breakbeat", "jersey club", "uk garage", "downtempo", "trip hop", "chillout", "jungle"],
    "house": ["deep house", "tech house", "progressive house", "electro house", "big room house", "bass house",
              "afro house", "dutch house", "hip house", "future house", "tropical house"],
    "techno": ["minimal techno", "melodic techno"],
    "trance": ["progressive trance", "vocal trance", "psytrance"],
    "dubstep": ["brostep", "riddim", "post dubstep"],
    "hardstyle": ["rawstyle", "jumpstyle"],
    "hardcore techno": ["gabber", "uptempo hardcore", "happy hardcore", "uk hardcore", "speedcore", "frenchcore"],
    "latin": ["reggaeton", "latin pop", "trap latino", "regional mexicano", "bachata", "salsa", "merengue",
              "dembow", "cumbia", "latin rock", "bossa nova", "mpb", "brazilian funk", "latin ballad", "tango"],
    "regional mexicano": ["corridos tumbados", "norteno", "banda", "sierreno", "mariachi"],
    "afrobeats": ["afropop", "amapiano", "afroswing", "afrobeat", "highlife"],
    "reggae": ["dancehall", "roots reggae", "dub", "ska", "reggae fusion", "lovers rock"],
    "jazz": ["smooth jazz", "jazz fusion", "free jazz", "avant garde jazz", "bebop", "soul jazz", "big band",
             "swing", "vocal jazz", "cool jazz", "acid jazz", "nu jazz", "jazz pop"],
    "blues": ["delta blues", "chicago blues", "electric blues"],
    "country": ["contemporary country", "country pop", "country rock", "americana", "bluegrass",
                "outlaw country", "alternative country", "neotraditional country", "texas country",
                "classic country", "bro country", "red dirt"],
    "folk": ["indie folk", "contemporary folk", "celtic", "irish folk", "appalachian folk", "country folk"],
    "christian": ["gospel", "contemporary christian", "christian rock", "worship", "southern gospel"],
    "gospel": ["contemporary gospel", "country gospel"],
    "classical": ["opera", "baroque", "contemporary classical", "orchestral", "film score"],
    "world": ["bhangra", "filmi", "rai", "world fusion", "flamenco"],
}

# Raw tag (normalized) -> genre id, for names that are not an id themselves.
_ALIASES: dict[str, str] = {
    # hip hop
    "hiphop": "hip hop", "rap": "hip hop", "hip hop rap": "hip hop", "rap hip hop": "hip hop", "hip hop music": "hip hop",
    "us rap": "hip hop", "american rap": "hip hop", "rap music": "hip hop",
    "trap music": "trap", "trap rap": "trap", "atlanta trap": "trap", "detroit trap": "trap", "mumble rap": "trap",
    "dirty south": "southern hip hop", "southern rap": "southern hip hop", "dirty south rap": "southern hip hop",
    "east coast rap": "east coast hip hop", "west coast rap": "west coast hip hop", "gangster rap": "gangsta rap",
    "conscious rap": "conscious hip hop", "political hip hop": "conscious hip hop", "underground rap": "underground hip hop",
    "hardcore rap": "hardcore hip hop", "abstract hip hop": "alternative hip hop", "alternative rap": "alternative hip hop",
    "alt hip hop": "alternative hip hop", "jazz hop": "jazz rap", "jazzy hip hop": "jazz rap", "boom bap rap": "boom bap",
    "emo hip hop": "emo rap", "sad rap": "emo rap", "rage rap": "rage", "pluggnb": "plugg", "plug": "plugg",
    "drill music": "drill", "brooklyn drill": "ny drill", "new york drill": "ny drill", "lofi hip hop": "lo fi hip hop",
    "lofi": "lo fi hip hop", "lo fi": "lo fi hip hop", "uk rap": "uk hip hop", "british hip hop": "uk hip hop",
    "melodic hip hop": "melodic rap", "christian rap": "christian hip hop", "gfunk": "g funk",
    # r&b and soul
    "rnb": "r&b", "r and b": "r&b", "r n b": "r&b", "randb": "r&b", "rhythm and blues": "r&b", "rnb soul": "r&b",
    "r&b soul": "r&b", "contemporary rnb": "contemporary r&b", "alternative rnb": "alternative r&b",
    "alt r&b": "alternative r&b", "alt rnb": "alternative r&b", "trapsoul": "alternative r&b", "pbr&b": "alternative r&b",
    "neosoul": "neo soul", "90s rnb": "90s r&b", "classic soul": "soul", "soul music": "soul", "blue-eyed soul": "blue eyed soul",
    "funky": "funk", "nu disco": "disco",
    # pop
    "synthpop": "synth pop", "dancepop": "dance pop", "electro pop": "electropop", "kpop": "k pop", "jpop": "j pop",
    "indiepop": "indie pop", "alt pop": "alternative pop", "dreampop": "dream pop", "cpop": "c pop", "pop music": "pop",
    # rock, punk, metal
    "rock n roll": "rock and roll", "rock & roll": "rock and roll", "rock&roll": "rock and roll",
    "alt rock": "alternative rock", "indie": "indie rock", "post grunge rock": "post grunge", "postpunk": "post punk",
    "poppunk": "pop punk", "punk rock": "punk", "classic metal": "heavy metal", "numetal": "nu metal",
    "melodic metalcore": "metalcore", "neue deutsche harte": "industrial metal", "prog rock": "progressive rock",
    "prog metal": "progressive metal", "psychedelic": "psychedelic rock", "emo rock": "emo",
    # electronic
    "dance": "dance pop",  # MusicBrainz "dance" on Chris Brown, Rihanna...: pop, not club music
    "electronic dance music": "edm", "electronic music": "electronic", "electro dance": "edm",
    "dnb": "drum and bass", "drum n bass": "drum and bass", "drum & bass": "drum and bass", "d&b": "drum and bass",
    "trap edm": "edm", "edm trap": "edm", "hybrid trap": "edm", "festival trap": "edm", "complextro": "electro house",
    "big room": "big room house", "2 step": "uk garage", "2step": "uk garage", "garage": "uk garage",
    "triphop": "trip hop", "chill": "chillout", "chillsynth": "synthwave", "retrowave": "synthwave",
    "outrun": "synthwave", "nu style gabber": "gabber", "funktronica": "electronic", "hands up": "electronic",
    "techno house": "techno",
    # latin, african, caribbean
    "latin music": "latin", "latino": "latin", "reggaeton music": "reggaeton", "neoperreo": "reggaeton",
    "latin trap": "trap latino", "trap latin": "trap latino", "corridos": "regional mexicano",
    "corrido": "regional mexicano", "corrido tumbado": "corridos tumbados", "musica mexicana": "regional mexicano",
    "mexican": "regional mexicano", "banda sinaloense": "banda", "cumbia mexicana": "cumbia", "funk carioca": "brazilian funk",
    "baile funk": "brazilian funk", "funk brasileiro": "brazilian funk", "afrobeat": "afrobeat", "afro beats": "afrobeats",
    "afro pop": "afropop", "naija": "afrobeats", "afro": "afrobeats", "afro swing": "afroswing", "ska punk": "ska",
    "2 tone": "ska", "roots": "roots reggae",
    # jazz, blues, country, folk, gospel, classical
    "jazz funk": "jazz fusion", "fusion": "jazz fusion", "avantgarde jazz": "avant garde jazz",
    "neo traditional country": "neotraditional country", "country music": "country", "alt country": "alternative country",
    "folk music": "folk", "contemporary christian music": "contemporary christian", "ccm": "contemporary christian",
    "praise & worship": "worship", "praise and worship": "worship", "christian music": "christian",
    "classical music": "classical", "soundtrack": "film score", "score": "film score",
}

_PARENT: dict[str, str | None] = {}
for _p, _kids in _TREE.items():
    _PARENT.setdefault(_p, None)
    for _k in _kids:
        if _PARENT.get(_k) not in (None, _p):
            raise ValueError(f"genre {_k!r} has two parents")
        _PARENT[_k] = _p

GENRES: frozenset[str] = frozenset(_PARENT)
TOP_LEVEL: frozenset[str] = frozenset(g for g, p in _PARENT.items() if p is None)

_SEP = re.compile(r"[-_/]+")
_AMP = re.compile(r"\s*&\s*")
_DROP = re.compile(r"['’.`]")
_SPACES = re.compile(r"\s+")


def normalize_tag(raw: str | None) -> str:
    """Lowercase, accents dropped, separators as spaces, "r & b" as "r&b", spaces collapsed."""
    text = unicodedata.normalize("NFKD", (raw or "").strip().lower())
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = _DROP.sub("", _SEP.sub(" ", text))
    text = _AMP.sub("&", text)
    return _SPACES.sub(" ", text).strip()


ALIASES: dict[str, str] = {normalize_tag(k): v for k, v in _ALIASES.items()}
for _a, _g in ALIASES.items():
    if _g not in GENRES:
        raise ValueError(f"alias {_a!r} points at unknown genre {_g!r}")
for _g in GENRES:
    if normalize_tag(_g) != _g:
        raise ValueError(f"genre id {_g!r} is not in normalized form")


@lru_cache(maxsize=8192)
def canonical(raw: str | None) -> str | None:
    """The genre id a raw tag names, or None for a tag that is not a known genre."""
    tag = normalize_tag(raw)
    if not tag:
        return None
    if tag in GENRES:
        return tag
    if tag in ALIASES:
        return ALIASES[tag]
    words = tag.split(" ")
    for i in range(1, len(words)):  # longest trailing words first
        tail = " ".join(words[i:])
        if tail in GENRES:
            return tail
        if tail in ALIASES and tail not in _NO_SUFFIX:
            return ALIASES[tail]
    return None


# Aliases too loose to match as the last words of a longer tag ("best of indie", "chill vibes").
_NO_SUFFIX = frozenset({"indie", "dance", "chill", "roots", "afro", "score", "garage", "fusion", "plug",
                        "psychedelic", "funky", "latino", "mexican", "naija", "lofi", "lo fi"})


def parent(genre: str) -> str | None:
    return _PARENT.get(genre)


def ancestors(genre: str) -> list[str]:
    """Parent first, up to the top-level genre."""
    out: list[str] = []
    p = _PARENT.get(genre)
    while p is not None:
        out.append(p)
        p = _PARENT.get(p)
    return out


def root(genre: str) -> str:
    """The top-level genre a genre belongs to (itself when top-level)."""
    chain = ancestors(genre)
    return chain[-1] if chain else genre


def is_top_level(genre: str) -> bool:
    return genre in TOP_LEVEL


def within(genre: str, broad: str) -> bool:
    """`genre` is `broad` or a descendant of it."""
    return genre == broad or broad in ancestors(genre)


@lru_cache(maxsize=512)
def descendants(genre: str) -> frozenset[str]:
    return frozenset(g for g in GENRES if g != genre and genre in ancestors(g))
