#!/usr/bin/env bash
# Start an isolated backend (serving frontend/dist) on VERIFY_PORT with a fresh data dir and an admin user.
set -euo pipefail
. "$(dirname "$0")/env.sh"
if [ -f "$VERIFY_PIDFILE" ] && kill -0 "$(cat "$VERIFY_PIDFILE")" 2>/dev/null; then
  echo "already running pid $(cat "$VERIFY_PIDFILE") on $VERIFY_PORT; run cleanup.sh first" >&2; exit 1
fi
if (exec 3<>/dev/tcp/127.0.0.1/$VERIFY_PORT) 2>/dev/null; then echo "port $VERIFY_PORT in use by someone else; pick another VERIFY_PORT" >&2; exit 1; fi
rm -rf "$VERIFY_DATA"; mkdir -p "$VERIFY_DATA" "$VERIFY_EVIDENCE"
cd "$REPO/backend"
BOOTLEG_DATA_DIR="$VERIFY_DATA" .venv/bin/python -m app.manage adduser "$VERIFY_USER" --password "$VERIFY_PASS" --admin
BOOTLEG_DATA_DIR="$VERIFY_DATA" nohup .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$VERIFY_PORT" >"$VERIFY_LOG" 2>&1 &
echo $! > "$VERIFY_PIDFILE"
# Ready = health ok AND login works (usable, not just listening).
for i in $(seq 1 60); do
  if curl -fsS "$BASE_URL/api/health" >/dev/null 2>&1 && \
     curl -fsS -X POST "$BASE_URL/api/auth/login" -H 'content-type: application/json' \
       -d "{\"username\":\"$VERIFY_USER\",\"password\":\"$VERIFY_PASS\"}" >/dev/null 2>&1; then
    echo "ready: $BASE_URL pid $(cat "$VERIFY_PIDFILE") data $VERIFY_DATA"; exit 0; fi
  kill -0 "$(cat "$VERIFY_PIDFILE")" 2>/dev/null || { echo "uvicorn died:"; tail -20 "$VERIFY_LOG"; exit 1; }
  sleep 0.5
done
echo "not ready after 30s"; tail -20 "$VERIFY_LOG"; exit 1
