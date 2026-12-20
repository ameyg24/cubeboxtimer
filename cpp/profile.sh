#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Use the last published two-shift implementation as the comparison.
git show d5b9ac9b58becd372226c87d1a4526d18b47be5c:cpp/flat.hpp > "$tmp/baseline.hpp"
"${CXX:-clang++}" -std=c++20 -O3 -Wall -Wextra -Werror -I"$tmp" \
  -DCUBEBOX_BASELINE cpp/profile.cpp -o "$tmp/profile"
platform=$(uname -s)
case "$platform" in
  Darwin) set -- /usr/bin/time -l ;;
  Linux) set -- perf stat -e instructions,cycles,branches,branch-misses,cache-misses ;;
  *) echo "Use macOS time -l or Linux perf stat" >&2; exit 1 ;;
esac
for order in "baseline flat avl" "flat avl baseline" "avl baseline flat"; do
  for engine in $order; do
    echo "engine $engine"
    if ! "$@" "$tmp/profile" "$engine" > "$tmp/check" 2> "$tmp/counters"; then
      cat "$tmp/counters" >&2
      exit 1
    fi
    cat "$tmp/counters" >&2
    if [ -f "$tmp/reference" ]; then
      cmp "$tmp/check" "$tmp/reference"
    else
      cp "$tmp/check" "$tmp/reference"
    fi
    cat "$tmp/check"
    if [ "$platform" = Darwin ]; then
      awk -v engine="$engine" '
        /instructions retired/ { instructions=$1 }
        /cycles elapsed/ { cycles=$1 }
        $2 == "updates," && cycles > 0 && instructions > 0 {
          printf "%s,%.3f,%.3f,%.3f\n", engine, instructions/$1, cycles/$1, instructions/cycles
        }
      ' "$tmp/counters" "$tmp/check" >> "$tmp/results"
    fi
  done
done

if [ -s "$tmp/results" ]; then
  echo 'engine,instructions_per_update,cycles_per_update,ipc'
  cat "$tmp/results"
fi
