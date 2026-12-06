#!/usr/bin/env bash
set -euo pipefail
export NPM_CONFIG_UPDATE_NOTIFIER=false
proof=$(realpath "$(dirname "$0")")
repo=$(realpath "${1:-$proof/../stage06-prepared}")
arc="$proof/vict-cf03-app-map-proof-0.0.0.tgz"
NPM_CONFIG_CACHE="$proof/pack-cache" npm pack "$proof/app" --offline --ignore-scripts --pack-destination "$proof" >"$proof/archive.log" 2>&1
sha256sum "$arc" >"$proof/archive.sha256"
tar -tzf "$arc" >"$proof/archive.inventory"
if grep -q '/node_modules/@victframework/' "$proof/archive.inventory"; then
  echo 'Unexpected workspace framework packages present in bundled app.' >&2;exit 1
fi
external=$(mktemp -d /tmp/cf03-app-map-clean-install-XXXXXX)
cd "$external"
printf '{"name":"cf03-external-consumer","version":"0.0.0","private":true}\n' >package.json
NPM_CONFIG_CACHE="$external/empty-cache" npm install --no-audit --no-fund --ignore-scripts --offline --omit=dev "$arc" >"$proof/install.log" 2>&1
cp "$repo/examples/cf03-app-map/verify-browser.mjs" ./verify-browser.mjs
sha256sum ./verify-browser.mjs >"$proof/verifier.sha256"
node --version
if find node_modules -type l ! -path '*/.bin/*' | grep -q .; then echo 'Unexpected symlink in installed closure.' >&2;exit 1;fi
test ! -d node_modules/@victframework
printf '%s\n' "$external" >"$proof/external-path"
export CF03_MAP_PORT=${CF03_MAP_PORT:-5584} CF03_MAP_PROOF_PORT=${CF03_MAP_PROOF_PORT:-5585} CF03_MAP_CDP_PORT=${CF03_MAP_CDP_PORT:-9584}
export CF03_MAP_PROOF_KEY=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
export CF03_MAP_RECEIPT_KEY=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
export CF03_MAP_EVIDENCE_DIR="$proof/browser-evidence"
node_modules/.bin/vict-cf03-app-map >"$proof/installed-app.log" 2>&1 &
v=$!
"${CF03_CHROMIUM:-chromium}" --headless --disable-dev-shm-usage --no-zygote --no-sandbox --disable-gpu --no-first-run --disable-background-networking --user-data-dir="$external/chromium" --remote-debugging-address=127.0.0.1 --remote-debugging-port="$CF03_MAP_CDP_PORT" about:blank >"$proof/installed-chromium.log" 2>&1 &
c=$!
trap 'kill "$v" "$c" 2>/dev/null || true; wait "$v" "$c" 2>/dev/null || true' EXIT
for _ in $(seq 1 160); do
  kill -0 "$v" && kill -0 "$c" || exit 1
  if curl --max-time 1 -sf "http://127.0.0.1:$CF03_MAP_PORT/api/map/structure" >/dev/null && curl --max-time 1 -sf "http://127.0.0.1:$CF03_MAP_CDP_PORT/json/list" >/dev/null; then
    node ./verify-browser.mjs
    exit 0
  fi
  sleep .25
done
exit 1
