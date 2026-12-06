#!/usr/bin/env bash
# Run the unchanged strict public consumer probes on an already-built checkout.
# Offline install transport uses the checkout's exact third-party lock and packed artifacts.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
if [[ $# -ne 1 || ! -d "$1" ]]; then
  printf 'Usage: %s ABSOLUTE_EXISTING_NPM_TARBALL_CACHE\n' "$0" >&2
  exit 2
fi
cache=$(cd "$1" && pwd)
export CF03_REAL_NPM
CF03_REAL_NPM=$(command -v npm)
export CF03_CANDIDATE_LOCK="$root/package-lock.json"
export PATH="$root/scripts/cf03-qualification/offline-bin:$PATH"
export npm_config_cache="$cache" npm_config_offline=true npm_config_ignore_scripts=true
cd "$root"
node scripts/verify-release-consumer.mjs
