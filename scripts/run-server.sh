#!/usr/bin/env bash
# Start or stop the live Bootleg server inside WSL. The Windows desktop app (desktop/) calls this:
#   wsl.exe -d Ubuntu -- bash -lc "~/bootleg/scripts/run-server.sh"        start (runs in the foreground)
#   wsl.exe -d Ubuntu -- bash -lc "~/bootleg/scripts/run-server.sh stop"   graceful stop
#   ~/bootleg/scripts/run-server.sh status                                 exit 0 when the server answers
#
# Every path and the port can be overridden with environment variables (used by tests);
# the defaults are the live setup. Secrets come from backend/.env, never from this file.
set -euo pipefail

PORT="${BOOTLEG_PORT:-8000}"
HOST="${BOOTLEG_HOST:-0.0.0.0}"
REPO="${BOOTLEG_REPO:-$HOME/bootleg}"
LIVE="${BOOTLEG_LIVE:-$HOME/bootleg-live}"
export BOOTLEG_DATA_DIR="${BOOTLEG_DATA_DIR:-$REPO/backend/data}"
export BOOTLEG_FRONTEND_DIST="${BOOTLEG_FRONTEND_DIST:-$LIVE/frontend/dist}"
UVICORN="${BOOTLEG_UVICORN:-$REPO/backend/.venv/bin/uvicorn}"
LOG_DIR="${BOOTLEG_LOG_DIR:-$HOME/bootleg-logs}"
LOG="$LOG_DIR/server.log"
LOG_MAX_BYTES="${BOOTLEG_LOG_MAX_BYTES:-5000000}"

healthy() {
  curl -fsS -m 3 "http://127.0.0.1:$PORT/api/health" 2>/dev/null | grep -Eq '"ok": ?true'
}

# PIDs of processes listening on $PORT (ours only: ss shows no PID for other users' sockets).
listening_pids() {
  ss -Hltnp "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true
}

# KEY=VALUE lines like backend/app/config.py reads them: variables already set win, quotes are
# stripped. Values are exported, never printed.
load_env_file() {
  local file="$1" line key value
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    case "$line" in '' | '#'*) continue ;; *=*) ;; *) continue ;; esac
    key="${line%%=*}"
    value="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value#[\"\']}"
    value="${value%[\"\']}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    [ -n "${!key+x}" ] && continue
    export "$key=$value"
  done <"$file"
}

# yt-dlp needs node. nvm only loads in interactive shells, so add the newest installed version.
add_node_to_path() {
  command -v node >/dev/null 2>&1 && return 0
  local dir newest=""
  for dir in "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin; do
    [ -x "$dir/node" ] && newest="$dir"
  done
  if [ -n "$newest" ]; then
    PATH="$newest:$PATH"
  else
    echo "warning: node not found; YouTube playback may fail" >&2
  fi
}

rotate_log() {
  mkdir -p "$LOG_DIR"
  if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG")" -gt "$LOG_MAX_BYTES" ]; then
    mv -f "$LOG" "$LOG.1"
  fi
}

start() {
  if healthy; then
    echo "Bootleg is already running on port $PORT."
    exit 0
  fi
  if [ -n "$(listening_pids)" ]; then
    echo "Port $PORT is in use by something that is not a healthy Bootleg server." >&2
    exit 1
  fi
  # The live worktree has no .env when it was never copied there: fall back to the repo's.
  if [ ! -f "$LIVE/backend/.env" ] && [ -f "$REPO/backend/.env" ]; then
    load_env_file "$REPO/backend/.env"
  fi
  add_node_to_path
  rotate_log
  cd "$LIVE/backend"
  echo "=== $(date '+%F %T') starting Bootleg on $HOST:$PORT ===" >>"$LOG"
  exec "$UVICORN" app.main:app --host "$HOST" --port "$PORT" --timeout-graceful-shutdown 5 >>"$LOG" 2>&1
}

stop() {
  local pids pid _
  pids="$(listening_pids)"
  if [ -z "$pids" ]; then
    echo "Bootleg is not running on port $PORT."
    exit 0
  fi
  for pid in $pids; do
    if grep -q uvicorn "/proc/$pid/cmdline" 2>/dev/null; then
      kill -TERM "$pid"
    else
      echo "Port $PORT is held by PID $pid, which is not uvicorn; leaving it alone." >&2
      exit 1
    fi
  done
  for _ in $(seq 1 50); do
    [ -z "$(listening_pids)" ] && { echo "Bootleg stopped."; exit 0; }
    sleep 0.2
  done
  echo "Bootleg did not stop within 10 seconds." >&2
  exit 1
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  status) healthy ;;
  *)
    echo "usage: $0 [start|stop|status]" >&2
    exit 2
    ;;
esac
