"""CLI: `python -m app.manage adduser <name> [--admin]`, `passwd <name>` and `update-ytdlp`."""
from __future__ import annotations

import argparse
import getpass
import sys

from sqlmodel import Session

from . import youtube_service
from .auth import create_user, set_password
from .db import get_engine, init_db
from .errors import ApiError


def _password(args: argparse.Namespace) -> str | None:
    if args.password is not None:
        return args.password
    password = getpass.getpass("Password: ")
    if password != getpass.getpass("Repeat password: "):
        print("Passwords do not match.", file=sys.stderr)
        return None
    return password


def cmd_adduser(args: argparse.Namespace) -> int:
    password = _password(args)
    if password is None:
        return 1
    init_db()
    try:
        with Session(get_engine()) as session:
            user = create_user(session, args.username, password, admin=args.admin)
            print(f"Created user '{user.username}'{' (admin)' if user.is_admin else ''}.")
    except ApiError as exc:
        print(f"Error: {exc.detail}", file=sys.stderr)
        return 1
    return 0


def cmd_passwd(args: argparse.Namespace) -> int:
    password = _password(args)
    if password is None:
        return 1
    init_db()
    try:
        with Session(get_engine()) as session:
            user = set_password(session, args.username, password)
            print(f"Changed the password of '{user.username}' and logged out all of their sessions.")
    except ApiError as exc:
        print(f"Error: {exc.detail}", file=sys.stderr)
        return 1
    return 0


def cmd_update_ytdlp(_: argparse.Namespace) -> int:
    result = youtube_service.update_ytdlp_blocking()
    print(result["output"])
    print(f"yt-dlp: {result['before']} -> {result['after']}")
    return 0 if result["ok"] else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.manage")
    sub = parser.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("adduser", help="create a user (the first user is always admin)")
    add.add_argument("username")
    add.add_argument("--admin", action="store_true")
    add.add_argument("--password", help="skip the prompt (scripting only; visible in process list)")
    add.set_defaults(func=cmd_adduser)
    pw = sub.add_parser("passwd", help="change a user's password and log out their sessions")
    pw.add_argument("username")
    pw.add_argument("--password", help="skip the prompt (scripting only; visible in process list)")
    pw.set_defaults(func=cmd_passwd)
    upd = sub.add_parser("update-ytdlp", help="pip install -U yt-dlp yt-dlp-ejs")
    upd.set_defaults(func=cmd_update_ytdlp)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
