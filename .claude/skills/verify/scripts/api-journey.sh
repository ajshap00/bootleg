#!/usr/bin/env bash
# API proof: search -> stream Range probe -> exact byte slice -> unauth 401. Needs network (YouTube Music).
# Writes evidence to $VERIFY_EVIDENCE/<run>/api/. Exit non-zero on any failed assertion.
set -uo pipefail
. "$(dirname "$0")/env.sh"
RUN="${RUN_ID:-$(date +%Y%m%d-%H%M%S)}"; OUT="$VERIFY_EVIDENCE/$RUN/api"; mkdir -p "$OUT"
J="$OUT/cookies.txt"; rc=0
a(){ if [ "$2" = "$3" ]; then echo "PASS $1 ($2)"; else echo "FAIL $1: got '$2' want '$3'"; rc=1; fi; }
{
curl -fsS -c "$J" -X POST "$BASE_URL/api/auth/login" -H 'content-type: application/json' -d "{\"username\":\"$VERIFY_USER\",\"password\":\"$VERIFY_PASS\"}" > "$OUT/login.json"
curl -fsS -b "$J" "$BASE_URL/api/search?q=frank%20ocean%20nights" > "$OUT/search.json"
ID=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["songs"][0]["videoId"])' "$OUT/search.json")
echo "videoId=$ID"; [ -n "$ID" ] || rc=1
curl -s -b "$J" -D "$OUT/probe.headers" -o "$OUT/probe.bin" -H 'Range: bytes=0-1' "$BASE_URL/api/stream/$ID"
H=$(tr -d '\r' < "$OUT/probe.headers" | tr 'A-Z' 'a-z')
a "probe status" "$(head -1 <<<"$H" | awk '{print $2}')" 206
a "probe content-type" "$(grep '^content-type:' <<<"$H" | awk '{print $2}')" audio/mp4
CR=$(grep '^content-range:' <<<"$H" | awk '{print $2" "$3}'); [[ "$CR" =~ ^bytes\ 0-1/[0-9]+$ ]] && echo "PASS content-range ($CR)" || { echo "FAIL content-range '$CR'"; rc=1; }
curl -s -b "$J" -o "$OUT/slice.bin" -H 'Range: bytes=1000000-1000999' "$BASE_URL/api/stream/$ID"
a "slice bytes" "$(stat -c %s "$OUT/slice.bin")" 1000
a "unauth stream" "$(curl -s -o /dev/null -w %{http_code} -H 'Range: bytes=0-1' "$BASE_URL/api/stream/$ID")" 401
} 2>&1 | tee "$OUT/result.txt"
rm -f "$J"   # cookie jar holds a session token; do not keep it as evidence
! grep -q '^FAIL' "$OUT/result.txt" && grep -q '^PASS slice' "$OUT/result.txt"
