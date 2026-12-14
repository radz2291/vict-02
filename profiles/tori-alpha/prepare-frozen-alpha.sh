#!/usr/bin/env bash
set -euo pipefail
profile=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
if [[ $# != 2 ]]; then
  echo 'Usage: bash prepare-frozen-alpha.sh <clean-seed-checkout> <disposable-install-checkout>' >&2
  exit 2
fi
seed=$(cd -- "$1" && pwd -P)
install=$(cd -- "$2" && pwd -P)
readarray -t id < <(node -e 'const a=require(process.argv[1]); for(const k of ["versionSeedCommit","releaseVersion","lockSha256","sourceTree","sourceCommit","node","npm"])console.log(a[k]);' "$profile/qualified-projection.json")
[[ $(node --version) == "${id[5]}" && $(npm --version) == "${id[6]}" ]]
[[ $(sha256sum "$profile/frozen-package-lock.json" | cut -d' ' -f1) == "${id[2]}" ]]
node "$profile/tools/project-alpha.mjs" "$seed" "$install" "${id[0]}" \
  "${id[1]}" "$profile/artifacts.json" "${id[0]}"
cp -- "$profile/frozen-package-lock.json" "$install/package-lock.json"
git -C "$install" add --update -- package.json package-lock.json packages
tree=$(git -C "$install" write-tree)
[[ "$tree" == "${id[3]}" ]]
export GIT_AUTHOR_NAME='R0 reproducible alpha profile' GIT_COMMITTER_NAME='R0 reproducible alpha profile'
export GIT_AUTHOR_EMAIL=r0-profile@example.invalid GIT_COMMITTER_EMAIL=r0-profile@example.invalid
export GIT_AUTHOR_DATE='@1797271200 +0000' GIT_COMMITTER_DATE='@1797271200 +0000'
commit=$(printf '%s\n' 'Freeze Tori alpha workspace projection and npm lock' |
  git -C "$install" -c commit.gpgsign=false -c i18n.commitEncoding=UTF-8 commit-tree "$tree" -p "${id[0]}")
[[ "$commit" == "${id[4]}" ]]
git -C "$install" checkout --detach "$commit"
[[ -z $(git -C "$install" status --porcelain) ]]
