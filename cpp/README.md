# Rolling statistics in C++20

[Flat](flat.hpp) runs in WebAssembly during CubeBox record-history replay. A circular buffer identifies the outgoing time. Two binary searches locate its sorted position and the insertion point. The contiguous shifts and trimmed sum take O(w) time per update for window width w. The kernel has no heap allocations. Its state occupies 812 bytes on the measured build, excluding the WebAssembly runtime and JavaScript results.

[Rolling](rolling.hpp) is the O(log w) alternative. An AVL tree tracks subtree sizes and 64-bit sums. A FIFO slot doubles as a stable node index, breaking ties without pointers. Subtracting two prefix sums produces the trimmed sum. The tree uses 1,624 bytes on this build. At these small widths the array beat the tree despite moving more elements. Full sorting won the native five-element case.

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
| 5 | 0.666 | 2.154 | 3.323 | 31.91 | 4.92 |
| 12 | 6.423 | 3.349 | 6.177 | 78.11 | 5.77 |
| 50 | 32.762 | 5.195 | 10.840 | 423.04 | 7.83 |
| 100 | 72.506 | 6.526 | 12.437 | 898.22 | 9.57 |

The [Node benchmark](../scripts/rollingBench.ts) checks exact equality against TypeScript for 399,837 complete windows plus 163 warmup positions. The [native benchmark](benchmark.cpp) compares each replay with full sorting. A separate native pass samples individual pushes. The local clock advances in roughly 42 ns ticks, so individual percentiles are coarse. Use whole-replay measurements for comparisons. These synthetic measurements exclude rendering, worker messaging, network and persistence.

## Boundary and failure modes

The app dispatches 5, 12, 50 and 100 windows for histories of at least 256 solves to the [adapter](../src/analytics/rollingWasm.ts). This conservative threshold limits instance setup on short histories. Each replay gets fresh state, so edits and deletes cannot leave stale entries. The app still rebuilds history on changes. Each push within that replay updates the window incrementally.

The ABI accepts unsigned integer milliseconds and penalty codes 0 (clean), 1 (+2), 2 (DNF). A DNF sorts last as UINT32_MAX. Reserving 2,000 ms of headroom prevents overflow. Trim ceil(w/20) from each end and report DNF if any remain. Negative result codes distinguish warmup (-1), DNF (-2) and invalid input (-3). The adapter uses the original TypeScript implementation for unsupported inputs or unavailable Wasm compilation.
