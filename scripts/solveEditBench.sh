#!/bin/sh
set -eu
tmp=$(mktemp -d "$PWD/.edit-bench.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
baseline=65b37c243f9622d3c7a75fcac64b6401ba871408
case "${1:-}" in
  --crossover)
    baseline=e6e25ef36e92f7550f63d1e33bdcc2465cf2ebdd
    export EDIT_MERGED=1 EDIT_CORRECTIONS=1 EDIT_RECENT=1 EDIT_CROSSOVER=1
    shift ;;
  --historical)
    baseline=5d7cbed7ba9118fa8df7bcee19ae64e87152da11
    export EDIT_MERGED=1 EDIT_CORRECTIONS=1 EDIT_RECENT=1 EDIT_HISTORICAL=1
    shift ;;
  --recent-ties)
    baseline=e8649e5f727490dd3f4a7d114666e8eb55b93ddd
    export EDIT_MERGED=1 EDIT_CORRECTIONS=1 EDIT_TIES=1 EDIT_RECENT=1
    shift ;;
  --recent)
    baseline=4a3fa64c802060f92cf61b140955b257293cafa6
    export EDIT_MERGED=1 EDIT_CORRECTIONS=1 EDIT_RECENT=1
    shift ;;
  --ties)
    baseline=4b3e3d7f5992633141be466dc69a8e5908687272
    export EDIT_MERGED=1 EDIT_CORRECTIONS=1 EDIT_TIES=1
    shift ;;
  --corrections)
    baseline=966f8046a11d3d53d885a12128fe44b5f9536627
    export EDIT_MERGED=1 EDIT_CORRECTIONS=1
    shift ;;
  --merged)
    baseline=854e935f3016fe2d875cec83a08fd7558c3bb2e7
    export EDIT_MERGED=1
    shift ;;
esac
git archive "$baseline" src > "$tmp/source.tar"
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
  *) echo "usage: $0 [--merged|--corrections|--ties|--recent|--recent-ties|--historical|--crossover] [--profile]" >&2; exit 2 ;;
esac
