"""Pure matching rules for unofficial releases (no I/O): see docs/API.md "Unofficial releases"."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from . import schemas as s
from .titles import fold_text

_NUM = {"one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7",
        "eight": "8", "nine": "9", "ten": "10", "ii": "2", "iii": "3", "iv": "4"}
_SYN = {"part": "pt", "volume": "vol"}
_STOP = {"the", "a", "an", "to", "of", "and"}
_NOISE = {"official", "audio", "video", "lyrics", "lyric", "hd", "music", "visualizer"}
BAD = re.compile(
    r"\b(review|reaction|snippets?|type beat|instrumentals?|reacts?|explained|ranking|432hz|"
    r"slowed|sped up|reverb|nightcore|8d|chopped)\b", re.I)
_EDITION = re.compile(
    r"\s*[\(\[][^\)\]]*(deluxe|edition|remaster|expanded|version|explicit|clean|bonus|anniversary|"
    r"reloaded|edited)[^\)\]]*[\)\]]", re.I)
_PAREN = re.compile(r"[\(\[][^\)\]]*[\)\]]")
_FEAT = re.compile(r"\b(feat\.?|ft\.?|featuring|prod\.?|produced by)\b.*$", re.I)
_GENERIC = {"intro", "outro", "skit", "interlude", "prelude", "outtro"}

AMBIGUOUS_SCORE = 90
GENERIC_TOLERANCE = 0.10
TRACK_TOLERANCE = 0.15
TRACK_TOLERANCE_SECONDS = 20
MIN_FULL_SECONDS = 20 * 60


def norm(text: str | None) -> str:
    """Compact match key: letters and digits of any script ("Мумий Тролль" -> "мумийтролль")."""
    t = fold_text(text or "")
    return re.sub(r"[^a-z0-9\u0080-\U0010ffff]", "", t.replace("&", "and").replace("$", "s"))


# A name with a trailing alias in brackets: "BTS (방탄소년단)", "Mr.Children (ミスチル)".
_ALIAS = re.compile(r"^(.*?\S)\s*[\(\[]([^\)\]]+)[\)\]]\s*$")


def name_keys(name: str | None) -> list[str]:
    """`norm` keys a name matches on: the whole name first, then for "Outer (Alias)" the outer name
    and, when it is written in another script than the outer name, the alias alone ("BTS (방탄소년단)"
    -> "bts방탄소년단", "bts", "방탄소년단"). A same-script alias like "Nirvana (US)" stays only part of
    the whole name, so "us" never matches on its own."""
    whole = norm(name)
    keys = [whole] if whole else []
    m = _ALIAS.match(name or "")
    if m:
        outer, alias = norm(m.group(1)), norm(m.group(2))
        if outer and outer not in keys:
            keys.append(outer)
        if alias and outer and alias.isascii() != outer.isascii() and alias not in keys:
            keys.append(alias)
    return keys


def same_name(a: str | None, b: str | None) -> bool:
    """Two artist names are the same act when any key of one equals any key of the other."""
    return bool(set(name_keys(a)) & set(name_keys(b)))


def strip_edition(title: str | None) -> str:
    return _EDITION.sub("", title or "").strip()


def toks(text: str | None) -> list[str]:
    t = fold_text(text or "")
    t = t.replace("&", " and ").replace("$", "s")
    t = re.sub(r"(?<=\w)[.'’](?=\w)", "", t)  # K.I.D.S. -> kids, don't -> dont
    return [_SYN.get(w, w) for w in (_NUM.get(w, w) for w in re.findall(r"[a-z0-9\u0080-\U0010ffff]+", t))]


def _core_toks(title: str | None) -> list[str]:
    return toks(_FEAT.sub("", _PAREN.sub(" ", title or "")))


@dataclass
class Candidate:
    id: str
    title: str
    channel: str
    duration: float | None
    track: s.Track | None = None


def _artist_in(artist: str, cand: Candidate) -> bool:
    hay = norm(cand.title) + norm(cand.channel)
    return any(k in hay for k in name_keys(artist))


def _bad_word(cand_title: str, wanted: str) -> bool:
    found = BAD.search(cand_title)
    return bool(found) and not BAD.search(wanted)


# ---------------------------------------------------------------- full video

def full_video_reject(tape: str, artist: str, total: float, cand: Candidate) -> str | None:
    """None when `cand` is accepted as the full-tape upload, else the rejection reason."""
    tt = [w for w in toks(strip_edition(tape)) if w not in _STOP]
    vt = toks(cand.title)
    if not tt or not set(tt) <= set(vt):
        return "title"
    last = tt[-1]
    for i, w in enumerate(vt[:-1]):
        nxt = vt[i + 1]
        if w == last and ((nxt.isdigit() and len(nxt) <= 2) or nxt == "trilogy") and nxt not in tt:
            return "sequel"
    if not _artist_in(artist, cand):
        return "artist"
    if _bad_word(cand.title, tape):
        return "bad-word"
    d = cand.duration or 0
    if total:
        ok = 0.6 * total <= d <= 1.6 * total
    else:
        ok = d >= MIN_FULL_SECONDS
    return None if ok else "duration"


def pick_full_videos(tape: str, artist: str, total: float, cands: list[Candidate]) -> list[Candidate]:
    """Accepted candidates, closest length to the MusicBrainz total first (longest when unknown)."""
    acc = [c for c in cands if full_video_reject(tape, artist, total, c) is None]
    if total:
        return sorted(acc, key=lambda c: abs((c.duration or 0) - total))
    return sorted(acc, key=lambda c: -(c.duration or 0))


# ---------------------------------------------------------------- SoundCloud sets

def set_reject(tape: str, artist: str, n_tracks: int, total: float, raw: dict[str, Any]) -> str | None:
    """None when a SoundCloud set (api-v2 playlist) is accepted as the tape, else the reason.

    Same title/artist/reject-word rules as a full video (artist in the set title, its uploader or
    its publisher artist); track count within 0.6-1.6x the MusicBrainz count (+1) and total length
    within 0.6-1.6x when known; at least 3 tracks when the tracklist is unknown.
    """
    user = (raw.get("user") or {}).get("username") or ""
    pub = (raw.get("publisher_metadata") or {}).get("artist") or ""
    cand = Candidate(id=str(raw.get("id")), title=raw.get("title") or "", channel=f"{user} {pub}",
                     duration=(raw.get("duration") or 0) / 1000 or None)
    reason = full_video_reject(tape, artist, 0, cand)
    if reason not in (None, "duration"):
        return reason
    count = int(raw.get("track_count") or 0)
    if n_tracks:
        if not 0.6 * n_tracks <= count <= 1.6 * n_tracks + 1:
            return "track-count"
    elif count < 3:
        return "track-count"
    if total and cand.duration and not 0.6 * total <= cand.duration <= 1.6 * total:
        return "duration"
    return None


def pick_sets(tape: str, artist: str, n_tracks: int, total: float, sets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Accepted sets, closest track count first, then closest length."""
    acc = [p for p in sets if p.get("kind", "playlist") == "playlist" and set_reject(tape, artist, n_tracks, total, p) is None]
    return sorted(acc, key=lambda p: (abs(int(p.get("track_count") or 0) - n_tracks) if n_tracks else 0,
                                      abs((p.get("duration") or 0) / 1000 - total) if total else 0))


# ---------------------------------------------------------------- per track

def _contains(hay: list[str], needle: list[str]) -> bool:
    n = len(needle)
    return n > 0 and any(hay[i:i + n] == needle for i in range(len(hay) - n + 1))


def is_generic(want: list[str]) -> bool:
    return len(want) == 1 and (want[0] in _GENERIC or len(want[0]) <= 3)


def track_reject(artist: str, title: str, length: float, cand: Candidate) -> str | None:
    want = _core_toks(title)
    if not want:
        return "title"
    full_toks = toks(cand.title)
    if not (_contains(_core_toks(cand.title), want) or _contains(full_toks, want)):
        return "title"
    if not _artist_in(artist, cand):
        return "artist"
    if _bad_word(cand.title, title):
        return "bad-word"
    generic = is_generic(want)
    d = cand.duration or 0
    if length and d:
        tol = GENERIC_TOLERANCE * length if generic else max(TRACK_TOLERANCE * length, TRACK_TOLERANCE_SECONDS)
        if abs(d - length) > tol:
            return "duration"
    if generic:
        # "Skit" must be the whole song name, not "Michael Blackson Skit".
        drop = set(toks(artist)) | _NOISE
        rest = [w for w in _core_toks(cand.title) if w not in drop]
        if rest != want:
            return "generic"
    return None


def pick_track(artist: str, title: str, length: float, cands: list[Candidate]) -> Candidate | None:
    return next((c for c in cands if track_reject(artist, title, length, c) is None), None)


# ---------------------------------------------------------------- streaming / list / artist

def is_streaming_album(tape: str, artist: str, album_title: str, album_artist: str) -> bool:
    if norm(strip_edition(album_title)) != norm(strip_edition(tape)):
        return False
    hay = norm(album_artist)
    return any(k in hay for k in name_keys(artist))


def pick_artist(name: str, candidates: list[dict[str, Any]]) -> str | None:
    """MusicBrainz artist id for `name`: one exact normalized name match with score >= 90, else one
    exact alias match ("Kanye West" is an alias of "Ye"), else None."""
    strong = [c for c in candidates if int(c.get("score") or 0) >= AMBIGUOUS_SCORE]
    # The whole name first; "Outer (Alias)" falls back to its outer name or alias only when the
    # whole name matches nothing, so the one-match rule does not get looser for plain names.
    for want in name_keys(name):
        exact = [c for c in strong if norm(c.get("name")) == want]
        if not exact:
            exact = [c for c in strong if any(norm(a) == want for a in c.get("aliases") or [])]
        if exact:
            return exact[0].get("id") if len(exact) == 1 else None
    return None


GOOD_STATUSES = {"Official", "Promotion", "Withdrawn"}
_TAPE_DROP = {"the", "a", "mixtape", "tape", "ep", "lp"}
_FIRST_PART = ("1", "vol1", "pt1")
_SUBTITLE = re.compile(r"[\(\[](?![^\)\]]*\b(?:vol|volume|pt|part)\b)[^\)\]]*[\)\]]", re.I)  # not "(Vol. 2)"


def tape_key(title: str | None) -> str:
    """Title as one comparable string: "The Leek, Vol. 2" == "The Leek (Vol. 2)", "GloFiles" == "Glo Files"."""
    return "".join(w for w in toks(strip_edition(title)) if w not in _TAPE_DROP)


def _keys_match(ka: str, kb: str) -> bool:
    if not ka or not kb:
        return False
    short, long_ = sorted((ka, kb), key=len)
    return long_ == short or (long_.startswith(short) and long_[len(short):] in _FIRST_PART)


def same_tape(a: str | None, b: str | None) -> bool:
    """Same tape after normalization. A missing "Vol. 1"/"Pt. 1" or a trailing "(subtitle)" is
    allowed: "The Come Up Mixtape Vol. 1" == "The Come Up", "Dedication #1 (Gangsta Grillz)" ==
    "The Dedication"."""
    if _keys_match(tape_key(a), tape_key(b)):
        return True
    return _keys_match(tape_key(_SUBTITLE.sub(" ", a or "")), tape_key(_SUBTITLE.sub(" ", b or "")))


def credible(rg: dict[str, Any], wiki_titles: list[str] | None) -> bool:
    """Is this mixtape-typed group a real release by the artist?

    With a Wikipedia mixtape list: it must match a listed title and not be Bootleg-only.
    Without one: at least one release must be Official, Promotion or Withdrawn."""
    statuses = set(rg.get("statuses") or [])
    if wiki_titles is None:
        return bool(statuses & GOOD_STATUSES)
    if statuses and statuses <= {"Bootleg"}:
        return False
    return any(same_tape(rg.get("title"), w) for w in wiki_titles)


def filter_release_groups(
    rgs: list[dict[str, Any]], official_titles: list[str], wiki_titles: list[str] | None = None
) -> list[dict[str, Any]]:
    """Keep credible groups (see `credible`); drop singles and titles the artist already has
    officially; dedupe (an Official/Promotion group wins over a status-less twin); newest first."""
    official = {norm(strip_edition(t)) for t in official_titles}
    seen: set[str] = set()
    kept = []
    ranked = sorted(rgs, key=lambda r: (bool(set(r.get("statuses") or []) & GOOD_STATUSES),
                                        r.get("first-release-date") or ""), reverse=True)
    for rg in ranked:
        key = norm(strip_edition(rg.get("title")))
        if rg.get("primary-type") == "Single" or not key or key in official or key in seen:
            continue
        if not credible(rg, wiki_titles):
            continue
        seen.add(key)
        kept.append(rg)
    kept.sort(key=lambda r: r.get("first-release-date") or "", reverse=True)
    # undated groups sort last
    return sorted(kept, key=lambda r: not (r.get("first-release-date") or ""))


# ---------------------------------------------------------------- projects outside Mixtape/Street

_EXTRA_SECONDARY_OK = {"Compilation"}
_SERIES_NUM = re.compile(r"\d{1,2}$")
_GENIUS_SKIP = re.compile(
    r"[\(\[][^\)\]]*\b(?:unofficial|re-?release|reissue|instrumentals?|sampler|remix(?:es)?|live|commentary|"
    r"streaming version|vinyl|deluxe|bonus|edition|version|anniversary|a-?side|b-?side)\b[^\)\]]*[\)\]]|\bsingles collection\b",
    re.IGNORECASE,
)


def same_title(a: str | None, b: str | None) -> bool:
    """`same_tape` without the "(subtitle)" allowance: "No Ceilings 3 [A-Side]" is not "No Ceilings 3",
    "Tha Carter III (Instrumentals)" is not "Tha Carter III"."""
    return _keys_match(tape_key(a), tape_key(b))


def _series_stem(title: str | None) -> str | None:
    """"Any Given Sunday #3" -> "anygivensunday"; None for a title without a trailing part number."""
    key = tape_key(title)
    stem = _SERIES_NUM.sub("", key)
    return stem if stem != key and len(stem) >= 4 else None


def needs_eps(promo: list[dict[str, Any]], corroborating_titles: list[str]) -> bool:
    """Whether `extra_releases` could keep a series sibling: some promo group a second source lists
    has a series stem. Decided without the official titles (a superset), so skipping the EP browse
    when False never changes the result."""
    return any(_series_stem(g.get("title")) and any(same_title(g.get("title"), c) for c in corroborating_titles)
               for g in promo)


def extra_releases(
    extra: list[dict[str, Any]],
    corroborating_titles: list[str],
    official_titles: list[str],
    listed_titles: list[str],
) -> list[dict[str, Any]]:
    """EP/album groups outside Mixtape/Street that count as unofficial releases (see docs/API.md):

    - a group with a Promotion/Withdrawn release whose title a second source also lists (the artist's
      Genius projects or the Wikipedia list). Promotion alone is not enough: Drake's fan-made
      "Drake "Drizzy" Rogers." is a Promotion release too.
    - an EP of the same numbered series as a group kept above ("Any Given Sunday #3" next to "#1").
    Never a Single, a Bootleg-only group, other secondary types (Live, DJ-mix, Remix, ...), an
    official title or one already listed."""
    official = {norm(strip_edition(t)) for t in official_titles}
    taken = {tape_key(t) for t in listed_titles}

    def eligible(g: dict[str, Any]) -> bool:
        statuses = set(g.get("statuses") or [])
        return (g.get("primary-type") in ("EP", "Album") and not _GENIUS_SKIP.search(g.get("title") or "")
                and set(g.get("secondary-types") or []) <= _EXTRA_SECONDARY_OK
                and not (statuses and statuses <= {"Bootleg"})
                and norm(strip_edition(g.get("title"))) not in official
                and tape_key(g.get("title")) not in taken)

    kept: list[dict[str, Any]] = []
    for g in extra:
        if g.get("promo") and eligible(g) and any(same_title(g.get("title"), c) for c in corroborating_titles):
            kept.append(g)
    stems = {st for g in kept if (st := _series_stem(g.get("title")))}
    for g in extra:
        if g not in kept and g.get("primary-type") == "EP" and eligible(g) and _series_stem(g.get("title")) in stems:
            kept.append(g)
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for g in kept:
        if (k := tape_key(g.get("title"))) and k not in seen:
            seen.add(k)
            out.append(g)
    return out


def genius_only(
    projects: list[dict[str, Any]],
    artist: str,
    wiki_titles: list[str] | None,
    official_titles: list[str],
    listed_titles: list[str],
) -> list[dict[str, Any]]:
    """Genius projects by the artist that Wikipedia's mixtape / free-release sections also name
    (`wikipedia.free_list`, not its album or EP sections) but MusicBrainz has no group for (two
    independent sources). Re-releases, deluxe/instrumental/live editions,
    "(Unofficial)" fan compilations, official titles and listed titles are skipped."""
    if not wiki_titles:
        return []
    official = {norm(strip_edition(t)) for t in official_titles}
    taken = {tape_key(t) for t in listed_titles}
    out: list[dict[str, Any]] = []
    for p in projects:
        title = p.get("title") or ""
        if not same_name(p.get("artist"), artist) or _GENIUS_SKIP.search(title) or not p.get("id"):
            continue
        key = tape_key(title)
        if not key or key in taken or norm(strip_edition(title)) in official:
            continue
        if any(same_title(title, w) for w in wiki_titles):
            taken.add(key)
            out.append(p)
    return out
