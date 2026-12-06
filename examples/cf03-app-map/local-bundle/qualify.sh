#!/usr/bin/env bash
set -euo pipefail
harness=$(realpath "$(dirname "$0")")
if [ "$#" -gt 0 ]; then
  repo=$(realpath "$1")
else
  repo=$(git -C "$harness" rev-parse --show-toplevel 2>/dev/null || realpath "$harness/../stage06-prepared")
fi
if [ "$#" -gt 1 ]; then proof=$(realpath -m "$2"); else proof=$(mktemp -d /tmp/cf03-map-bundle-proof-XXXXXX); fi
if [[ "$proof/" == "$repo/"* ]]; then echo 'Proof output must be outside the source checkout.' >&2;exit 1;fi
mkdir -p "$proof"
if [ -e "$proof/app" ]; then echo 'Use an empty proof directory to avoid old build artifacts.' >&2;exit 1;fi
git -C "$repo" rev-parse HEAD >"$proof/source-sha"
git -C "$repo" status --short >"$proof/source-status"
if [ -s "$proof/source-status" ]; then echo 'Proof requires a clean, frozen checkout.' >&2;exit 1;fi
printf 'Proof output: %s\n' "$proof"
cp "$harness/run-packaged.sh" "$harness/run-archive.sh" "$proof/"
node -p 'JSON.stringify({node:process.version,platform:process.platform,arch:process.arch})' >"$proof/runtime-environment.json"
node "$harness/build-client.mjs" "$repo" "$proof/app/dist/public" >"$proof/client-build.log" 2>&1
node "$harness/build-server.mjs" "$repo" "$proof/app" >"$proof/server-build.log" 2>&1
node "$harness/package.mjs" "$repo" "$proof/app" >"$proof/package.log" 2>&1
bash "$proof/run-packaged.sh" "$repo" >"$proof/verify-installed.log" 2>&1
bash "$proof/run-archive.sh" "$repo" >"$proof/verify-extracted.log" 2>&1
git -C "$repo" status --short >"$proof/source-status-after"
if [ -s "$proof/source-status-after" ] || [ "$(git -C "$repo" rev-parse HEAD)" != "$(cat "$proof/source-sha")" ]; then
  echo 'Source changed during qualification; do not accept this proof.' >&2;exit 1
fi
