#!/bin/sh
set -eu
# Import a second, unmodified copy of the old analytics and worker code.
baseline=065a778d866979f6109393348ef0b4b597c8847f
tmp=$(mktemp -d "$PWD/.session-bench.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$baseline" src > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
TZ=UTC SESSION_BASELINE="$tmp/src" vite-node scripts/sessionBench.ts
