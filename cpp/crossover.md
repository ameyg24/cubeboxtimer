# When does the tree win?

The shipping WebAssembly kernel uses the flat array for windows up to 100.
The native experiment extends capacity to 10,000 for both kernels. For mixed
inputs the array won all 12 paired trials at 3,500 solves and only 7 at
4,000. The AVL tree won all 12 at 4,500. No single threshold fits all four
workloads, and the app’s supported sizes are far below that region.

## Native results

Apple M4, Apple Clang 17.0.0, C++20, -O3. Values are median nanoseconds per
update over 12 timed batches. Each cell lists flat array / AVL tree.

| Stream | 100 | 2,000 | 4,000 | 10,000 |
|---|---:|---:|---:|---:|
| Mixed | 41 / 136 | 114 / 200 | 217 / 218 | 519 / 260 |
| Increasing | 26 / 82 | 144 / 165 | 276 / 187 | 683 / 222 |
| Ties | 26 / 135 | 66 / 192 | 201 / 210 | 512 / 238 |
| DNF bursts | 40 / 131 | 56 / 169 | 87 / 193 | 192 / 233 |

[All 56 measurements with paired wins](results/m4-crossover.csv)

Mixed uses the seeded penalty distribution from the app benchmark.
Increasing inputs force a move from the smallest rank to the largest.
The tied stream has eight possible values. The burst stream disqualifies
60 of every 1,000 arrivals consecutively. In a 10,000-solve burst window
more DNFs survive than the trim allows, so the array skips its summation.
A workload can change the crossover even on one CPU.

## Reproduction

Run `npm run --silent benchmark:crossover` for CSV. The [harness](crossover.cpp)
prefills the window, excludes two warmups, then alternates which algorithm
runs first. Each batch measures 16,384 replacements. Output arrays must match
exactly, with independent full sorts at four positions in each configuration.
Only the new outputs are timed. CI performs a shorter correctness sweep
without a speed requirement. The native test uses wider tree indices than
the production-size benchmark. Results do not predict browser crossover points.
