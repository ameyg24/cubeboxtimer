#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"${CXX:-clang++}" -std=c++20 -O1 -g -Wall -Wextra -Werror -pedantic \
  -fsanitize="${SANITIZERS:-address,undefined}" -fno-sanitize-recover=all -fno-omit-frame-pointer \
  cpp/test.cpp -o "$tmp/test"
"$tmp/test"
# Exercise the portable counter workload even when the host disallows perf.
"${CXX:-clang++}" -std=c++20 -O2 -Wall -Wextra -Werror -pedantic \
  cpp/recordProfile.cpp -o "$tmp/records"
"$tmp/records" separate > "$tmp/reference"
"$tmp/records" fused > "$tmp/current"
cmp "$tmp/reference" "$tmp/current"
