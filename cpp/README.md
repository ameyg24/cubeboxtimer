# Rolling statistics in C++20

[Flat](flat.hpp) runs in WebAssembly during CubeBox record-history replay. A circular buffer identifies the outgoing time. Two binary searches locate the outgoing and incoming ranks. A single shift moves the intervening keys. The contiguous shifts and trimmed sum take O(w) time per update for window width w. The kernel has no heap allocations. Its state occupies 812 bytes on the measured build, excluding the WebAssembly runtime and JavaScript results.

[Rolling](rolling.hpp) is the O(log w) alternative. An AVL tree tracks subtree sizes and 64-bit sums. A FIFO slot doubles as a stable node index, breaking ties without pointers. Subtracting two prefix sums produces the trimmed sum. The tree uses 1,624 bytes on this build. At these small widths the array beat the tree despite moving more elements. Full sorting won the native five-element case.

See the [paired before/after profile](profiling.md) for CPU counters and
WebAssembly timings and the [native width sweep](crossover.md) for larger windows.

[Session replay](session.md) covers the dashboard reducer, the one-page
Wasm memory limit and comparisons with the previous TypeScript implementation.

## Reproduce

Run from the repository root after npm ci. The web build uses the checked-in module, so it needs no C++ compiler.

```sh
npm run test:cpp          # Clang, ASan and UBSan
npm run benchmark:cpp     # Clang -O3
npm run build:wasm        # Zig 0.14.1 on PATH, or set ZIG to the executable
npm run test:run
npm run benchmark:rolling
```

Set CXX to change the native compiler. If Apple ASan hangs during startup, use SANITIZERS=undefined locally and run both sanitizers on Linux. CI rebuilds the embedded module and checks for drift.

## Local measurements

Apple M4, Apple Clang 17.0.0, Node 24.13.0, Zig 0.14.1. Both benchmarks replay the same seeded 100,000 synthetic solves with +2 and DNF penalties. Each uses three warmups and the median of 21 timed replays with alternating or rotating order. Times below are milliseconds per entire replay. The Node columns convert average nanoseconds per update to replay time. They include instance creation, input checks, the JS/Wasm boundary and result objects, with compilation warmed up. Native timings use preallocated output. Compare implementations within each runtime.

| Window | C++ full sort | C++ flat | C++ AVL | Node TypeScript | Node Wasm flat |
|---|---:|---:|---:|---:|---:|
| 5 | 0.666 | 1.553 | 3.318 | 32.47 | 4.67 |
| 12 | 6.175 | 2.146 | 6.096 | 78.62 | 4.67 |
| 50 | 30.391 | 3.326 | 10.441 | 416.71 | 5.83 |
| 100 | 69.987 | 4.005 | 12.192 | 883.25 | 6.77 |

The [Node benchmark](../scripts/rollingBench.ts) checks exact equality against TypeScript for 399,837 complete windows plus 163 warmup positions. The [native benchmark](benchmark.cpp) compares each replay with full sorting. A separate native pass times 128 pushes per batch because individual updates can be shorter than a clock tick. The reported percentiles describe batch means. These synthetic measurements exclude rendering, worker messaging, network and persistence.

## Boundary and failure modes

The app dispatches 5, 12, 50 and 100 windows for histories of at least 256 solves to the [adapter](../src/analytics/rollingWasm.ts). This conservative threshold limits instance setup on short histories. Standalone batch calculations use fresh windows. The [record stream](records.md) retains four capacity-specific C++ windows in one Wasm instance across [incremental personal record updates](../docs/architecture/overview.md#personal-records-recordsts).

The ABI accepts unsigned integer milliseconds and penalty codes 0 (clean), 1 (+2), 2 (DNF). A DNF sorts last as UINT32_MAX. Reserving 2,000 ms of headroom prevents overflow. Trim ceil(w/20) from each end and report DNF if any remain. Negative result codes distinguish warmup (-1), DNF (-2) and invalid input (-3). The adapter uses the original TypeScript implementation for unsupported inputs or unavailable Wasm compilation.

## Incremental record benchmark

Run `npm run benchmark:records` after `npm ci`. The [benchmark](../scripts/recordBench.ts)
compares chronological sort plus full record replay with a warmed worker cache.
Each round appends one synthetic solve, clones the entire input and passes
the same newly cloned objects to both methods in alternating order. It checks
the complete PB timeline and current records for exact equality each round.

Apple M4, Node 24.13.0, three warmups and 21 measured appends per starting
size. Median times in milliseconds for ordered histories follow.

| Starting solves | Full replay | Cached update | Speedup | Separate input clone |
|---:|---:|---:|---:|---:|
| 1,000 | 0.462 | 0.029 | 15.79× | 0.305 |
| 100,000 | 42.098 | 2.185 | 19.27× | 30.091 |
| 1,000,000 | 455.403 | 24.633 | 18.49× | 364.699 |

Ratios use unrounded times. Both compute columns exclude the clone. At 1M
solves the clone alone took longer than the cached update. This measurement
does not include UI, scheduling, persistence or a browser message round trip.

The original four-instance benchmark warmed up with 10,000 solves, then timed 100,000 pushes into
the live record stream. p50/p95/p99 were 0.458/0.542/0.584 microseconds,
including timer overhead. These timings cover four rolling windows and PB
detection only. Prefix validation and snapshot copies occur outside this loop.
