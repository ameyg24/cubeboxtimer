#!/bin/sh
set -eu
tmp=$(mktemp -d "$PWD/.edit-bench.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive 65b37c243f9622d3c7a75fcac64b6401ba871408 src > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
EDIT_BASELINE="$tmp/src" vite-node scripts/solveEditBench.ts
