#!/bin/sh
set -eu
baseline=f7aeccfadcc844c74a3eaeca6f3669d979c4aafc
tmp=$(mktemp -d "$PWD/.record-bench.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$baseline" src > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
RECORD_BASELINE="$tmp/src" vite-node scripts/recordPatchBench.ts
