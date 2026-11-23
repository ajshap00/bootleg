"""Pure URL rewrite rules for the image proxy's size hint (`/api/img?u=..&s=px`).

Rewrites stay within the same host family as the input URL; anything unrecognised passes through.
"""
import re
from urllib.parse import urlparse

MAX_SIZE = 1200

_GOOGLE_WH = re.compile(r"=w(\d+)-h(\d+)")
_GOOGLE_S = re.compile(r"=s(\d+)")
_YT_PATH = re.compile(r"^(/vi(?:_webp)?/[^/]+/)(default|mqdefault|hqdefault|sddefault|hq720|maxresdefault)\.(jpg|webp)$")
_CAA = re.compile(r"/front-(?:250|500|1200)$")
_SND = re.compile(r"-(?:large|t\d+x\d+)(\.\w+)$")


def clamp(size: int) -> int:
    return max(1, min(size, MAX_SIZE))


def _host_is(url: str, *suffixes: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return any(host == x or host.endswith("." + x) for x in suffixes)


def _google(url: str, s: int) -> list[str]:
    m = _GOOGLE_WH.search(url)
    if m:
        w, h = int(m.group(1)), int(m.group(2))
        nh = max(1, round(h * s / w)) if w else s
        return [_GOOGLE_WH.sub(f"=w{s}-h{nh}", url, count=1)]
    if _GOOGLE_S.search(url):
        return [_GOOGLE_S.sub(f"=s{s}", url, count=1)]
    return []


def _ytimg(url: str, s: int) -> list[str]:
    p = urlparse(url)
    m = _YT_PATH.match(p.path)
    if not m:
        return []
    base, ext = m.group(1), m.group(3)
    names = ["mqdefault"] if s <= 180 else ["hqdefault"] if s <= 360 else (
        ["maxresdefault", "hq720", "sddefault", "hqdefault"] if s > 480 else ["hq720", "sddefault", "hqdefault"]
    )
    # Variant-specific query params (sqp/rs signatures) do not apply to another variant.
    return [f"{p.scheme}://{p.netloc}{base}{n}.{ext}" for n in names]


def _caa(url: str, s: int) -> list[str]:
    if not _CAA.search(urlparse(url).path):
        return []
    sizes = [250] if s <= 250 else [500] if s <= 500 else [1200, 500]
    return [_CAA.sub(f"/front-{n}", url.split("?")[0]) for n in sizes]


def _sndcdn(url: str, s: int) -> list[str]:
    if not _SND.search(url) or s <= 100:
        return []
    return [_SND.sub(rf"-t{n}x{n}\1", url) for n in ([300] if s <= 300 else [500])]


def candidates(url: str, size: int | None) -> list[str]:
    """Upstream URLs to try in order for `url` at `size` px; the original is always the final fallback."""
    if not size or size <= 0:
        return [url]
    s = clamp(size)
    if _host_is(url, "googleusercontent.com", "ggpht.com"):
        out = _google(url, s)
    elif _host_is(url, "ytimg.com"):
        out = _ytimg(url, s)
    elif _host_is(url, "coverartarchive.org"):
        out = _caa(url, s)
    elif _host_is(url, "sndcdn.com"):
        out = _sndcdn(url, s)
    else:
        out = []
    return list(dict.fromkeys(out + [url]))
