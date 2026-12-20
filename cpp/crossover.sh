#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"${CXX:-clang++}" -std=c++20 -O3 -Wall -Wextra -Werror cpp/crossover.cpp -o "$tmp/crossover"
"$tmp/crossover"
