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
