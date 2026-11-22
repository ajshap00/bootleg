# Sourced by the other scripts. Override any var before calling.
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
export VERIFY_PORT="${VERIFY_PORT:-8790}"
export VERIFY_ROOT="${VERIFY_ROOT:-/tmp/bootleg-verify}"      # scratch: data dir, pid, logs (removed by cleanup)
export VERIFY_DATA="$VERIFY_ROOT/data-$VERIFY_PORT"
export VERIFY_PIDFILE="$VERIFY_ROOT/uvicorn-$VERIFY_PORT.pid"
export VERIFY_LOG="$VERIFY_ROOT/uvicorn-$VERIFY_PORT.log"
export VERIFY_EVIDENCE="${VERIFY_EVIDENCE:-$SKILL_DIR/evidence}"  # durable: cleanup never touches it
export VERIFY_USER="${VERIFY_USER:-verify}"
export VERIFY_PASS="${VERIFY_PASS:-verify-pass-123}"
export BASE_URL="http://127.0.0.1:$VERIFY_PORT"
# Chromium needs libnss3/libnspr4/libasound2; on hosts without them use the user-space copy (see SKILL.md).
LIBS="$HOME/.cache/bootleg-verify-libs/root/usr/lib/x86_64-linux-gnu"
[ -d "$LIBS" ] && export LD_LIBRARY_PATH="$LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
