#!/usr/bin/env bash
# From any working directory in a Linux cloud/CI runner. Keep loopback only.
set -eu
cd -- "$(dirname -- "$0")/../.."
dir=$(mktemp -d /tmp/cf03-browser-proof-XXXXXX)
vp= cp=
cleanup() {
  rc=$?
  trap - EXIT
  [ -z "${vp}" ] || kill "$vp" 2>/dev/null || true
  [ -z "${cp}" ] || kill "$cp" 2>/dev/null || true
  [ -z "${vp}" ] || wait "$vp" 2>/dev/null || true
  [ -z "${cp}" ] || wait "$cp" 2>/dev/null || true
  if [ "$rc" -ne 0 ]; then
    printf 'Browser proof logs: %s\n' "$dir" >&2
    for log in "$dir/vite.log" "$dir/chromium.log"; do tail -n 15 "$log" >&2 || true; done
  else
    case "$dir" in /tmp/cf03-browser-proof-*) rm -rf -- "$dir";; esac
  fi
  exit "$rc"
}
trap cleanup EXIT
CF03_RELAY_DATA_DIR="$dir/data" node_modules/.bin/vite --config examples/cf03-native-binding-proof/vite.config.ts >"$dir/vite.log" 2>&1 &
vp=$!
"${CF03_CHROMIUM:-chromium}" --headless --disable-dev-shm-usage --no-zygote --no-sandbox --disable-gpu --no-first-run --disable-background-networking --user-data-dir="$dir/chromium" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9272 about:blank >"$dir/chromium.log" 2>&1 &
cp=$!
for _ in $(seq 1 60); do
  kill -0 "$vp" "$cp"
  if curl -sf http://127.0.0.1:5272/desk/dispatch >/dev/null && curl -sf http://127.0.0.1:9272/json/list >/dev/null; then
    node examples/cf03-native-binding-proof/verify-browser.mjs
    exit 0
  fi
  sleep .25
done
printf 'Relay Desk or isolated browser did not listen on loopback.\n' >&2
exit 1
