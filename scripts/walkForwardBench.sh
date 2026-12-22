#!/bin/sh
set -eu
baseline=0909475ce5e10922c585a4afefb462847d44a1de
tmp=$(mktemp -d "$PWD/.walk-forward.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$baseline" src/analytics > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
export WALK_BASELINE="$tmp/src/analytics"
if [ "${1:-}" = "--verify" ]; then
  vite-node scripts/verifyForecasts.ts
else
  vite-node scripts/walkForwardBench.ts
fi
