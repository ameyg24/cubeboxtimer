# Dashboard replay measurements

On an Apple M4, the median time to compute a complete session summary for
100,000 synthetic solves fell from 151.271 ms to 10.936 ms (13.8×). This
compares two versions of the whole analytics function, including the
TypeScript changes. It measures neither a single solve nor a rendered page.

## Where the time went

The old implementation sorted every five-solve window twice, once for the
best average and once for the worst. It sorted every twelve-solve window
again to find the best average of twelve. On 25,000 solves those three scans
alone took 35.001 ms against 37.795 ms for the complete summary.

[SessionExtrema](session.hpp) updates two fixed-capacity sorted windows
and retains three extrema in a single pass. Each solve crosses the Wasm
boundary once. Warmup and disqualified windows leave previous records intact.
With no valid window, the corresponding result is insufficient. The reducer
has 184 bytes of state and makes no heap allocations. The native test compares
every prefix of a separate 100,000-solve stream with a full-sort oracle.

[Session analytics](../src/analytics/sessionStats.ts) uses a fresh instance
for each eligible summary. Edits and deletions therefore need no cache
invalidation here. The incremental personal record stream remains separate.
Histories below 256 solves, unsupported times such as fractional milliseconds,
and unavailable Wasm use the original sorting path. A late invalid input can
incur the cost of a partial scan followed by a full TypeScript replay.

TypeScript collects totals and single records without spreading the history
into function arguments, which previously overflowed the stack on a local
200,000-solve import. A second pass combines variance and streak length
once the final mean is known. [Daily rows](../src/worker/dashboardStats.ts)
skip historical extrema altogether, keep at most five solve references per
local date and reuse one date formatter per report. Grouping needs O(days)
extra storage in addition to the input and output.

## Reproduce

Use a checkout containing baseline commit
[065a778](https://github.com/ameyg24/cubeboxtimer/commit/065a778d866979f6109393348ef0b4b597c8847f)
and run these commands from the repository root.

```sh
npm ci
npm run benchmark:session
```

The [runner](../scripts/sessionBench.sh) extracts the baseline source into a
temporary directory and uses UTC for the date buckets. The [benchmark](../scripts/sessionBench.ts)
feeds both versions identical prefixes of a seeded synthetic history with
+2 and DNF penalties. The daily case spans 250 days of 100 solves each.
It alternates execution order, discards five warmup pairs and records 101
pairs. It checks exact output equality after each pair outside the timer.

Apple M4, Node 24.13.0, Zig 0.14.1. Values are nearest-rank p50 / p95 / p99
in milliseconds per complete call.

| Workload | Solves | Previous | Updated |
|---|---:|---:|---:|
| Session | 255 | 0.381 / 0.463 / 0.478 | 0.372 / 0.464 / 0.557 |
| Session | 256 | 0.372 / 0.431 / 0.469 | 0.065 / 0.091 / 0.094 |
| Session | 25,000 | 37.795 / 38.466 / 39.805 | 2.741 / 2.832 / 2.939 |
| Session | 100,000 | 151.271 / 156.122 / 167.175 | 10.936 / 11.315 / 11.388 |
| Historical extrema only | 25,000 | 35.001 / 35.475 / 35.739 | 1.481 / 1.540 / 1.559 |
| Daily rows | 25,000 | 47.143 / 47.930 / 48.628 | 3.848 / 4.227 / 4.317 |

At 255 solves both paths use sorting and p99 increased in this run. Tail
estimates from 101 samples are sensitive to scheduling and garbage collection.
The timings include instance creation where applicable and exclude cold
compilation, worker messaging, rendering, persistence and network activity.

## Memory tradeoff

The raw module grew from 1,426 to 4,555 bytes. The linker now reserves a
32 KiB stack for the nonrecursive kernels and caps each instance at one
64 KiB page, down from 17 initial pages (1,114,112 bytes). This measures
WebAssembly linear memory length. Physical resident memory and JavaScript
heap usage were not measured. Revisit the cap before adding large local
buffers or recursion. Tests check the page limit and unchanged memory
buffer across 100,000 updates.
