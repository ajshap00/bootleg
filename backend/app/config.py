"""Settings read from the environment once at import time."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent.parent


def _load_env_file(path: Path) -> None:
    """KEY=VALUE lines from backend/.env (gitignored); real environment variables win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


if not os.environ.get("BOOTLEG_NO_ENV_FILE"):
    _load_env_file(_BACKEND_DIR / ".env")


def _flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    db_url: str
    secure_cookie: bool
    host: str
    port: int
    frontend_dist: Path
    wiki_contact: str
    spotify_client_id: str = ""
    spotify_client_secret: str = field(default="", repr=False)  # never logged
    lastfm_api_key: str = field(default="", repr=False)  # song tags for genre mixes; never logged
    # Keep yt-dlp current by itself: a daily `pip install -U`, and soon after YouTube lookups fail.
    ytdlp_auto_update: bool = True
    ytdlp_update_delay: float = 120.0  # seconds after startup before the first check

    @property
    def covers_dir(self) -> Path:
        return self.data_dir / "covers"


def load_settings() -> Settings:
    data_dir = Path(os.environ.get("BOOTLEG_DATA_DIR", _BACKEND_DIR / "data")).resolve()
    db = os.environ.get("BOOTLEG_DB")
    db_url = f"sqlite:///{db}" if db else f"sqlite:///{data_dir / 'bootleg.db'}"
    dist = os.environ.get("BOOTLEG_FRONTEND_DIST", _BACKEND_DIR.parent / "frontend" / "dist")
    return Settings(
        data_dir=data_dir,
        db_url=db_url,
        secure_cookie=_flag("BOOTLEG_SECURE_COOKIE"),
        host=os.environ.get("BOOTLEG_HOST", "0.0.0.0"),
        port=int(os.environ.get("BOOTLEG_PORT", "8000")),
        frontend_dist=Path(dist).resolve(),
        wiki_contact=os.environ.get("BOOTLEG_WIKI_CONTACT", "").strip(),
        spotify_client_id=os.environ.get("SPOTIFY_CLIENT_ID", "").strip(),
        spotify_client_secret=os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip(),
        lastfm_api_key=os.environ.get("LASTFM_API_KEY", "").strip(),
        ytdlp_auto_update=os.environ.get("BOOTLEG_YTDLP_AUTO_UPDATE", "1").strip().lower() not in {"0", "false", "no", "off"},
        ytdlp_update_delay=float(os.environ.get("BOOTLEG_YTDLP_UPDATE_DELAY", "120")),
    )


settings = load_settings()
