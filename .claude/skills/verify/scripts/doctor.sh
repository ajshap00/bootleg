#!/usr/bin/env bash
# Read-only: is the instance we started alive, owned by us, and serving the SPA + auth?
. "$(dirname "$0")/env.sh"; rc=0
chk(){ if eval "$2" >/dev/null 2>&1; then echo "ok   $1"; else echo "FAIL $1"; rc=1; fi; }
chk "pidfile process alive" '[ -f "$VERIFY_PIDFILE" ] && kill -0 "$(cat "$VERIFY_PIDFILE")"'
chk "port $VERIFY_PORT owned by our pid" 'ss -ltnp "sport = :$VERIFY_PORT" | grep -q "pid=$(cat "$VERIFY_PIDFILE"),"'
chk "GET /api/health ok" 'curl -fsS "$BASE_URL/api/health" | grep -q "\"ok\"[: ]*true"'
chk "SPA served at / (frontend/dist present)" 'curl -fsS "$BASE_URL/" | grep -q "<div id=\"root\">"'
chk "unauthenticated /api/auth/me is 401" '[ "$(curl -s -o /dev/null -w %{http_code} "$BASE_URL/api/auth/me")" = 401 ]'
chk "login works" 'curl -fsS -X POST "$BASE_URL/api/auth/login" -H "content-type: application/json" -d "{\"username\":\"$VERIFY_USER\",\"password\":\"$VERIFY_PASS\"}"'
chk "chromium launchable" '(cd "$SKILL_DIR/harness" && node -e "import(\"playwright\").then(async p=>{const b=await p.chromium.launch();await b.close()})")'
echo "frontend/dist built: $(stat -c %y "$REPO/frontend/dist/index.html" 2>/dev/null)"
exit $rc
