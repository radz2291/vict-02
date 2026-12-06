#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/../.."
dir=$(mktemp -d /tmp/cf03-app-map-browser-XXXXXX)
export CF03_MAP_PORT=${CF03_MAP_PORT:-5294} CF03_MAP_PROOF_PORT=${CF03_MAP_PROOF_PORT:-5295} CF03_MAP_CDP_PORT=${CF03_MAP_CDP_PORT:-9294}
export CF03_MAP_PROOF_KEY=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
export CF03_MAP_RECEIPT_KEY=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
v= c=
cleanup() {
  rc=$?
  trap - EXIT
  [ -z "$v" ] || kill "$v" 2>/dev/null || true
  [ -z "$c" ] || kill "$c" 2>/dev/null || true
  [ -z "$v" ] || wait "$v" 2>/dev/null || true
  [ -z "$c" ] || wait "$c" 2>/dev/null || true
  if [ "$rc" -ne 0 ]; then
    printf 'App Map browser logs: %s\n' "$dir" >&2
    tail -25 "$dir/vite.log" >&2 || true
  else
    case "$dir" in /tmp/cf03-app-map-browser-*) rm -rf -- "$dir";; esac
  fi
  exit "$rc"
}
trap cleanup EXIT
node_modules/.bin/vite --config examples/cf03-app-map/vite.config.ts --port "$CF03_MAP_PORT" >"$dir/vite.log" 2>&1 &
v=$!
"${CF03_CHROMIUM:-chromium}" --headless --disable-dev-shm-usage --no-zygote --no-sandbox --disable-gpu --no-first-run --disable-background-networking --user-data-dir="$dir/chromium" --remote-debugging-address=127.0.0.1 --remote-debugging-port="$CF03_MAP_CDP_PORT" about:blank >"$dir/chromium.log" 2>&1 &
c=$!
for _ in $(seq 1 120); do
  kill -0 "$v" && kill -0 "$c" || { tail -20 "$dir/chromium.log" >&2 || true; exit 1; }
  if curl --max-time 1 -sf "http://127.0.0.1:$CF03_MAP_PORT/api/map/structure" >/dev/null && curl --max-time 1 -sf "http://127.0.0.1:$CF03_MAP_CDP_PORT/json/list" >/dev/null; then
    node examples/cf03-app-map/verify-browser.mjs
    exit 0
  fi
  sleep .25
done
echo 'App Map or isolated Chromium failed to listen on loopback.' >&2
exit 1
