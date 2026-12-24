#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"${CXX:-clang++}" -std=c++20 -O3 -Wall -Wextra -Werror -pedantic cpp/recordProfile.cpp -o "$tmp/records"
platform=$(uname -s)
case "$platform" in
  Darwin) set -- /usr/bin/time -l ;;
  Linux) set -- perf stat -e instructions,cycles,branches,branch-misses,cache-misses ;;
  *) echo "Use macOS time -l or Linux perf stat" >&2; exit 1 ;;
esac
for pair in 1 2 3 4 5 6; do
  order="separate fused"
  if [ $((pair % 2)) -eq 0 ]; then order="fused separate"; fi
  for mode in $order; do
    if ! "$@" "$tmp/records" "$mode" > "$tmp/out" 2> "$tmp/counters"; then
      cat "$tmp/counters" >&2
      exit 1
    fi
    if [ -f "$tmp/reference" ]; then
      cmp "$tmp/reference" "$tmp/out"
    else
      cp "$tmp/out" "$tmp/reference"
      cat "$tmp/out"
    fi
    echo "pair $pair $mode" >&2
    cat "$tmp/counters" >&2
    if [ "$platform" = Darwin ]; then
      awk -v mode="$mode" -v pair="$pair" '
        /instructions retired/ { instructions=$1 }
        /cycles elapsed/ { cycles=$1 }
        $2 == "solves," && cycles > 0 && instructions > 0 {
          printf "%d,%s,%.4f,%.4f\n", pair, mode, instructions/$1, cycles/$1
        }
      ' "$tmp/counters" "$tmp/out"
    fi
  done
done
