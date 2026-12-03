#!/usr/bin/env bash
# Recreate the nested checkouts of this workspace: clone, name the remotes,
# initialize submodules. Safe to run again: an existing checkout is fetched,
# never reset or switched to another branch.
#
#   scripts/bootstrap.sh [--no-submodules]
#
# Remotes follow the fork workflow: `upstream` is the UniXNU organization,
# `origin` is the fork. Override the owners with UPSTREAM_ORG and FORK_OWNER.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
UPSTREAM_ORG=${UPSTREAM_ORG:-UniXNU}
FORK_OWNER=${FORK_OWNER:-zus12873}
SUBMODULES=yes
[ "${1:-}" = "--no-submodules" ] && SUBMODULES=no

# name | branch upstream publishes | submodule mode
REPOS=(
  "UniXNU|main|recursive"
  "UniXNU-sheng|main|recursive"
  "UniXNU-sm8550-common|main|none"
  "uefi-sheng|sheng|recursive"
  "NativeMetal|2077|none"
  "LLM-Docs|main|none"
)

for entry in "${REPOS[@]}"; do
  IFS='|' read -r name branch mode <<<"$entry"
  dir="$ROOT/$name"

  if [ ! -d "$dir/.git" ]; then
    echo "== clone $name"
    git clone --origin upstream --branch "$branch" \
      "https://github.com/$UPSTREAM_ORG/$name.git" "$dir"
  fi

  if ! git -C "$dir" remote get-url origin >/dev/null 2>&1; then
    git -C "$dir" remote add origin "https://github.com/$FORK_OWNER/$name.git"
  fi

  echo "== fetch $name"
  git -C "$dir" fetch --quiet --prune upstream
  git -C "$dir" fetch --quiet --prune origin ||
    echo "warning: the fork of $name could not be fetched" >&2

  if [ "$SUBMODULES" = yes ] && [ "$mode" = recursive ]; then
    echo "== submodules $name"
    git -C "$dir" submodule update --init --recursive --jobs 8
  fi
done

echo
printf '%-22s %-10s %-10s %s\n' checkout branch commit "ahead/behind upstream"
for entry in "${REPOS[@]}"; do
  IFS='|' read -r name branch mode <<<"$entry"
  dir="$ROOT/$name"
  head=$(git -C "$dir" symbolic-ref --quiet --short HEAD || echo detached)
  counts=$(git -C "$dir" rev-list --left-right --count "HEAD...upstream/$branch" | tr '\t' '/')
  printf '%-22s %-10s %-10s %s\n' "$name" "$head" "$(git -C "$dir" rev-parse --short HEAD)" "$counts"
done
