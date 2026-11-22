#!/usr/bin/env bash
# Kill only the uvicorn we started (pidfile) and delete scratch state. Evidence is never touched.
. "$(dirname "$0")/env.sh"
if [ -f "$VERIFY_PIDFILE" ]; then
  pid=$(cat "$VERIFY_PIDFILE")
  # guard against pid reuse: only kill if the command line is our uvicorn on our port
  if tr '\0' ' ' < /proc/$pid/cmdline 2>/dev/null | grep -q "uvicorn app.main:app.*--port $VERIFY_PORT"; then
    kill "$pid"; for i in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid"
  fi
fi
rm -rf "$VERIFY_DATA" "$VERIFY_PIDFILE" "$VERIFY_LOG"
echo "cleaned port $VERIFY_PORT; evidence kept at $VERIFY_EVIDENCE"
