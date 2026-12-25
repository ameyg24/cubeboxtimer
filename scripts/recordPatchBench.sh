#!/bin/sh
set -eu
baseline=f7aeccfadcc844c74a3eaeca6f3669d979c4aafc
case "${1:-}" in
  --buffers) baseline=275bff1bf4aab61301e357578c6b8f4141d08d48 ;;
  "") ;;
  *) echo "usage: $0 [--buffers]" >&2; exit 2 ;;
esac
tmp=$(mktemp -d "$PWD/.record-bench.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$baseline" src > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
RECORD_MODE="${1:-}" RECORD_BASELINE="$tmp/src" vite-node scripts/recordPatchBench.ts
