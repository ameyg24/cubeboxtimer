#!/bin/sh
set -eu
tmp=$(mktemp -d "$PWD/.edit-bench.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive 65b37c243f9622d3c7a75fcac64b6401ba871408 src > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
export EDIT_BASELINE="$tmp/src"
case "${1:-}" in
  "") vite-node scripts/solveEditBench.ts ;;
  --profile)
    if [ "$(uname -s)" != Darwin ]; then
      echo "The hardware counter pass requires macOS /usr/bin/time -l" >&2
      exit 1
    fi
    for pair in 1 2 3 4; do
      order="prior current"
      if [ $((pair % 2)) -eq 0 ]; then order="current prior"; fi
      for mode in $order; do
        echo "pair $pair $mode"
        EDIT_PROFILE="$mode" /usr/bin/time -l vite-node scripts/solveEditBench.ts
      done
    done ;;
  *) echo "usage: $0 [--profile]" >&2; exit 2 ;;
esac
