# Cost of replacing a solve

The [previous implementation](https://github.com/ameyg24/cubeboxtimer/blob/d5b9ac9b58becd372226c87d1a4526d18b47be5c/cpp/flat.hpp)
removed a value by shifting the suffix left and inserted its replacement
by shifting another suffix right. The [new kernel](flat.hpp) finds both
ranks first and moves only the keys between them. If the ranks coincide,
no other key moves. An equal incoming time still advances the circular buffer.
Worst-case complexity remains linear in the window width.

## Native counters

Run `npm run profile:cpp` from a checkout containing commit `d5b9ac9`.
The [driver](profile.cpp) replays 100,000 seeded solves 20 times with a
100-solve window. The script rotates the execution order and compares
checksums across three implementations. On macOS it calls `/usr/bin/time -l`.
On Linux it requests counters with `perf stat` where permissions allow.

Apple M4, Apple Clang 17.0.0, -O3. Medians from [three processes per implementation](results/m4-counters.csv).

| Kernel | Instructions per update | Cycles per update | Instructions per cycle |
|---|---:|---:|---:|
| Prior flat | 701.828 | 260.677 | 2.692 |
| Current flat | 354.676 | 168.778 | 2.102 |
| AVL | 1,169.337 | 488.857 | 2.392 |

The new array used 49.5% fewer retired instructions and 35.3% fewer cycles
per update. The instruction rate also fell. Finishing fewer instructions
more than compensated for that lower rate. The counters cover the whole
process including startup, fixture construction, warmup and checksum work.
No cache or branch-miss data was available on this host.

## WebAssembly regression comparison

Run `npm run benchmark:kernel` with Node dependencies installed and the same
baseline commit available. The [driver](../scripts/kernelBench.ts) loads the
previous embedded bytes directly from Git and the current module from the
working tree. It alternates execution order, discards five warmup pairs and
measures 101 pairs on the same 100,000 synthetic solves. Every output,
including warmup and DNF codes, must match before results are reported.

Apple M4, Node 24.13.0, Zig 0.14.1. Times are milliseconds per 100,000-solve
batch. The p99 is the second slowest of 101 observations.

| Window | Prior p50 | Current p50 | Prior p95 | Current p95 | Prior p99 | Current p99 |
|---|---:|---:|---:|---:|---:|---:|
| 5 | 3.628 | 3.255 | 3.745 | 3.348 | 3.859 | 3.362 |
| 12 | 4.747 | 3.546 | 4.832 | 3.650 | 4.952 | 3.711 |
| 50 | 6.585 | 4.731 | 6.752 | 4.847 | 6.766 | 4.890 |
| 100 | 8.277 | 5.744 | 8.402 | 5.857 | 8.421 | 5.877 |

At width 100 the median batch took 30.6% less time. This measures pushes
across the JS/Wasm boundary using precomputed inputs and preallocated output.
It excludes module compilation, object conversion, worker delivery and UI
rendering. The [adapter benchmark](README.md#local-measurements) includes
input checks and the cost of building JavaScript result objects.

## Native record detection

Run `npm run profile:records` to isolate the arithmetic in the
[combined record kernel](records.md). The [driver](recordProfile.cpp)
models the previous layout with four generic windows and moves the old
TypeScript comparisons into native C++ for this experiment. Both paths
use the same fixture, accumulate a checksum of all changed averages
and execute without a JavaScript boundary. Each process makes 20 passes
over 100,000 solves. Across all twelve processes the count was 2,300
improved averages per process with an identical checksum.

The [runner](recordProfile.sh) alternates order for six pairs. On Apple
M4 with Apple Clang 17.0.0 and `-O3`, macOS `/usr/bin/time -l` reported
the following medians from [per-process counters](results/m4-record-counters.csv).
These cover the entire process, including setup and checksum work.

| Layout | Instructions per solve | Cycles per solve |
|---|---:|---:|
| Four generic windows | 996.593 | 470.138 |
| Combined windows | 1015.472 | 461.647 |

The combined layout retired slightly more instructions and used slightly
fewer cycles. These small differences do not explain the larger change
in [Node replay time](records.md#paired-replay). That comparison also
changes the language boundary, call count and number of instances.
