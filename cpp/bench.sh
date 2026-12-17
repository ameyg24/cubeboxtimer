#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"${CXX:-clang++}" -std=c++20 -O3 -Wall -Wextra -Werror cpp/benchmark.cpp -o "$tmp/benchmark"
"$tmp/benchmark"
