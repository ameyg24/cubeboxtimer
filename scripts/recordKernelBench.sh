#!/bin/sh
set -eu
baseline=4cbde123e56c69c5ae309a78869893b9a404ac99
tmp=$(mktemp -d "$PWD/.record-kernel.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$baseline" src/analytics > "$tmp/source.tar"
tar -xf "$tmp/source.tar" -C "$tmp"
RECORD_KERNEL_BASELINE="$tmp/src/analytics" vite-node scripts/recordKernelBench.ts
