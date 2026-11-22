#!/usr/bin/env bash
# Run one or more journeys: ./run.sh shell login-api   (default: both). BROWSER=webkit to switch engine.
. "$(dirname "$0")/../scripts/env.sh"; cd "$(dirname "$0")"
export RUN_ID="${RUN_ID:-$(date +%Y%m%d-%H%M%S)}"; rc=0
for j in "${@:-shell login-api}"; do for k in $j; do echo "== $k (run $RUN_ID)"; node "journeys/$k.mjs" || rc=1; done; done
echo "evidence: $VERIFY_EVIDENCE/$RUN_ID"; exit $rc
