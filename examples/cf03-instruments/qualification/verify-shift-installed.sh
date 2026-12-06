#!/usr/bin/env bash
set -eu
here=$(pwd)
target=$(node -p "require('./package-proof.json').products.find(x=>x.id==='shift' && x.status.includes('passed')).dir")
data=$(mktemp -d /tmp/cf03-shift06-browser-XXXXXX)
vp= bp=
cleanup() {
   [ -z "$vp" ] || kill -- "-$vp" 2>/dev/null || true
   [ -z "$bp" ] || kill "$bp" 2>/dev/null || true
   [ -z "$vp" ] || wait "$vp" 2>/dev/null || true
   [ -z "$bp" ] || wait "$bp" 2>/dev/null || true
}
trap cleanup EXIT
cd "$target"
node --import tsx node_modules/@victframework/scaffolder/dist/cli.js composite check examples/cf03-shift-desk examples/cf03-shift-desk/contracts.ts --source-evidence >"$here/shift-source.json"
export CF03_SHIFT_FIXTURE_KEY=$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')
CF03_SHIFT_DATA_DIR="$data/storage" setsid npm start -- --port 5395 >"$here/shift-browser-server.log" 2>&1 &
vp=$!
"${CF03_CHROMIUM:-/tmp/chromium}" --headless --no-sandbox --disable-gpu --disable-background-networking --user-data-dir="$data/browser" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9395 about:blank >"$here/shift-browser-chromium.log" 2>&1 &
bp=$!
cd "$here"
ready=0
for _ in $(seq 1 90); do
   kill -0 "$vp" "$bp"
   if curl -sf http://127.0.0.1:5395/api/desk >/dev/null && curl -sf http://127.0.0.1:9395/json/list >/dev/null ; then
      node verify-shift-installed-browser.mjs
      ready=1
      break
   fi
   sleep .25
done
if [ "$ready" -ne 1 ]; then echo "Installed browser did not reach readiness" >&2; exit 1; fi
cleanup; vp= bp=
cd "$target"
CF03_VERIFY_PORT=5397 node examples/cf03-shift-desk/verify-flow.mjs
node --import tsx examples/cf03-shift-desk/verify-agent.mjs
