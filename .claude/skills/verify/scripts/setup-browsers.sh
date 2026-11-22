#!/usr/bin/env bash
# One-time: install the Playwright harness + Chromium + WebKit. When the host lacks system libs and you have no sudo
# (WSL/dev boxes), this also fetches the missing .debs with `apt-get download` (no root), unpacks them under
# ~/.cache/bootleg-verify-libs/root, and links them into WebKit's private lib dir (its MiniBrowser wrapper
# overwrites LD_LIBRARY_PATH). env.sh then puts that dir on LD_LIBRARY_PATH automatically.
# With sudo available, prefer: cd harness && sudo npx playwright install-deps chromium webkit
set -euo pipefail
. "$(dirname "$0")/env.sh"
cd "$SKILL_DIR/harness"
npm install --no-audit --no-fund
npx playwright install chromium webkit
if ! node -e 'import("playwright").then(async p=>{for(const b of [p.chromium,p.webkit]){await (await b.launch()).close()}})' 2>/dev/null; then
  L="$HOME/.cache/bootleg-verify-libs"; mkdir -p "$L/debs" "$L/root"
  PKGS=$(npx playwright install-deps --dry-run chromium webkit 2>&1 | sed -n '/^  /p' | tr -d ' ' | tr '\n' ' ')
  (cd "$L/debs" && apt-get download $PKGS) && for f in "$L"/debs/*.deb; do dpkg -x "$f" "$L/root"; done
  for W in "$HOME"/.cache/ms-playwright/webkit-*/minibrowser-wpe; do
    mkdir -p "$W/sys/lib"; cp -a --update=none "$L/root/usr/lib/x86_64-linux-gnu/." "$W/sys/lib/"
  done
  . "$(dirname "$0")/env.sh"
fi
node -e 'import("playwright").then(async p=>{for(const b of [p.chromium,p.webkit]){await (await b.launch()).close();console.log(b.name(),"launches")}})'
