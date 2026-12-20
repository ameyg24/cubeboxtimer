#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Use the last published two-shift implementation as the comparison.
git show d5b9ac9b58becd372226c87d1a4526d18b47be5c:cpp/flat.hpp > "$tmp/baseline.hpp"
"${CXX:-clang++}" -std=c++20 -O3 -Wall -Wextra -Werror -I"$tmp" \
  -DCUBEBOX_BASELINE cpp/profile.cpp -o "$tmp/profile"
case "$(uname -s)" in
  Darwin) set -- /usr/bin/time -l ;;
  Linux) set -- perf stat -e instructions,cycles,branches,branch-misses,cache-misses ;;
  *) echo "Use macOS time -l or Linux perf stat" >&2; exit 1 ;;
esac
for order in "baseline flat avl" "flat avl baseline" "avl baseline flat"; do
  for engine in $order; do
    echo "engine $engine"
    "$@" "$tmp/profile" "$engine" > "$tmp/check"
    if [ -f "$tmp/reference" ]; then
      cmp "$tmp/check" "$tmp/reference"
    else
      cp "$tmp/check" "$tmp/reference"
    fi
    cat "$tmp/check"
  done
done
