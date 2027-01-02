# Measuring incremental analytics delivery

Run `npm run benchmark:delivery` after `npm ci`. The [paired benchmark](../../scripts/deliveryBench.ts)
runs two independent worker cores with the same incremental C++ record engine.
The only difference is how the next dataset reaches each core. One receives
all rows and the other receives the changed range.

Each trial appends one synthetic 3×3 solve to an ordered history. The harness
alternates execution order and checks every version, current mark and record
event for exact equality. It initializes both cores, warms up with five
appends and measures 101 more per starting size. Percentiles use nearest rank.

## Original delivery results on Apple M4 with Node 24.13.0

These measurements predate the record update plan. The benchmark on current
main also includes the changes measured separately below.

Delivery includes message construction, structured cloning of the incoming
message, validation and application in the core. The combined columns add
record computation and cloning of the response. All times are milliseconds.

| Starting solves | Input | Delivery p50 | Delivery p95 | Delivery p99 | Combined p50 | Combined p95 | Combined p99 |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1,000 | Full | 0.386 | 0.417 | 0.568 | 0.439 | 0.474 | 0.633 |
| 1,000 | Patch | 0.006 | 0.011 | 0.019 | 0.057 | 0.076 | 0.089 |
| 25,000 | Full | 9.304 | 12.317 | 13.728 | 10.054 | 12.983 | 14.249 |
| 25,000 | Patch | 0.072 | 0.117 | 0.124 | 0.434 | 0.532 | 0.570 |
| 100,000 | Full | 40.350 | 49.148 | 65.965 | 43.298 | 52.078 | 67.587 |
| 100,000 | Patch | 0.237 | 0.426 | 0.473 | 1.462 | 1.856 | 2.401 |

At 100,000 solves, full input delivery consumed most of the measured time.
Sending one new row reduced median combined time by 29.6×. Reusing the
other rows also keeps object identities stable inside the worker.

These local timings exclude React session flattening, storage, UI rendering,
thread scheduling and the browser event loop. Long-range edits and bulk
imports can approach a full copy. With 101 samples, the p99 is the second
slowest observation and is sensitive to garbage collection and machine load.
See [worker ownership and recovery](overview.md#versioned-updates).

## Record updates after a patch

Run `npm run benchmark:record-patches` after `npm ci` with
[baseline f7aeccf](https://github.com/ameyg24/cubeboxtimer/commit/f7aeccfadcc844c74a3eaeca6f3669d979c4aafc)
available in the local Git history. The [runner](../../scripts/recordPatchBench.sh)
extracts the old sender and worker into a temporary directory. Both versions
use range patches and the same C++20/Wasm rolling kernels. The change removes
repeated history checks for updates with a provable chronological prefix.

The [benchmark](../../scripts/recordPatchBench.ts) builds identical synthetic
histories for independent worker cores, alternates execution order, warms up
with five updates, then measures 501 pairs per scenario. Every response must
match, including solve IDs, timestamps and prior records. The initial and
final histories also have to match full chronological replay. A separate
[worker test](../../src/worker/__tests__/recordUpdates.test.ts) checks full
replay after each burst of three edits in a 360-operation seeded workload.

Total time includes constructing the update, cloning and applying it, cloning
the query, computing records and cloning the result. The query column isolates
the updated core's compute call, excluding patch processing. All entries are
nearest-rank p50 / p95 / p99 in milliseconds on Apple M4 with Node 24.13.0.

| Starting solves and update | Previous total | Updated total | Updated query |
|---|---:|---:|---:|
| 1,000 ordered append | 0.0565/0.0701/0.0854 | 0.0425/0.0512/0.0598 | 0.0032/0.0055/0.0105 |
| 25,000 ordered append | 0.3393/0.3732/0.7515 | 0.0993/0.1184/0.6599 | 0.0038/0.0058/0.0140 |
| 100,000 ordered append | 1.2078/1.3371/2.5501 | 0.2272/0.3002/1.4825 | 0.0057/0.0110/0.0192 |
| 100,000 interleaved append | 2.7198/4.1781/5.5262 | 0.3128/0.5562/2.5587 | 0.0086/0.0187/0.0321 |
| 100,000 first review flag | 1.3470/1.4793/2.7376 | 0.3132/0.4241/1.7126 | 0.0049/0.0077/0.0093 |
| 100,000 last penalty | 1.3810/2.4205/3.8538 | 0.3188/0.5732/3.2545 | 0.0151/0.0284/0.0345 |
| 100,000 undo last solve | 1.2255/1.4021/1.6032 | 0.2279/0.3015/1.4857 | 0.0146/0.0202/0.0278 |

At 100,000 starting solves the median total fell 5.3× for ordered appends
and 8.7× when the newer session appeared before the older half of the data.
In the latter case each insertion lands in the middle of the flat array.
The review case toggles a flag on the first solve. The penalty case alternates
DNF and +2 on the last solve. Undo removes one final solve per iteration.

These synthetic in-process timings exclude session flattening, thread scheduling,
rendering, storage and network activity. They include the remaining linear
costs of range detection and array copying. Long record timelines increase
response cost. Tail latency varies with machine load and garbage collection.
In an earlier 101-pair sample the ordered 100,000-solve p99 rose from 1.63
to 1.72 ms. The longer run above showed a decrease. Neither sample establishes
a production latency guarantee.

## Session preparation and record updates

Run `npm ci` and `npm run benchmark:projection`. This
[paired benchmark](../../scripts/projectionBench.ts) starts with immutable
session arrays. It reproduces the two independent `flatMap` calls in the
[old dashboard](https://github.com/ameyg24/cubeboxtimer/blob/0acb0ca/src/hooks/useSolveSessions.js)
and [old sender](https://github.com/ameyg24/cubeboxtimer/blob/0acb0ca/src/hooks/useAnalyticsDataset.js)
and compares them with the [shared view](overview.md#shared-session-views).
Both paths use independent instances of the same worker core and the
same C++20/Wasm rolling code. The change is in TypeScript input preparation.

Each scenario starts from the deterministic seed-42 history. After the
initial snapshot and ten warm-up pairs, 301 measured pairs alternate which
path runs first. Each pair checks dashboard row identity at every position,
exact patch and response equality, version acknowledgements and a single
changed row. Initial and final records must match full chronological replay.
Checks run outside timed regions.

Preparation includes the dashboard selection and worker input grouping.
Total time also includes range detection, message construction, structured
cloning of the update and query, patch application, record computation and
response cloning. Timings below are nearest-rank **p50 / p95 / p99 in ms**
using Node 24.13.0 on an Apple M4. This is the second of two complete local
runs with the final benchmark.

| Starting solves and mode | Prior preparation | Shared preparation | Prior total | Shared total |
|---|---:|---:|---:|---:|
| 1000 single | 0.0144/0.0176/0.0222 | 0.0014/0.0022/0.0043 | 0.0542/0.0649/0.0757 | 0.0410/0.0503/0.0595 |
| 25000 single | 0.3892/0.5379/1.9490 | 0.0108/0.0135/0.0185 | 0.5072/0.7147/2.1498 | 0.1217/0.1607/0.2290 |
| 100000 single | 1.4488/2.7224/4.2051 | 0.0389/0.0504/0.0847 | 1.7187/3.0720/4.5967 | 0.2898/0.6422/1.7273 |
| 100000 split | 1.4525/2.7055/3.1145 | 0.1056/0.1245/0.2530 | 1.7900/3.1998/4.0440 | 0.4193/0.4995/1.7042 |
| 100000 many | 1.4836/2.7399/3.7292 | 0.1193/0.1385/0.2970 | 1.8230/3.2675/4.1259 | 0.4381/0.5893/1.9199 |
| 100000 inactive | 0.7267/0.7684/1.9359 | 0.0011/0.0015/0.0024 | 0.8831/0.9418/2.1019 | 0.0404/0.0426/0.0464 |
| 100000 review | 1.4801/3.9803/6.2024 | 0.0391/0.0781/0.1193 | 1.8264/4.8860/9.3907 | 0.3636/1.0157/2.3013 |
| 100000 penalty | 1.4403/2.6721/2.8084 | 0.0385/0.0543/0.0677 | 1.7808/3.0727/3.2150 | 0.3643/0.4382/1.6451 |
| 100000 undo | 1.4375/2.6823/2.8459 | 0.0383/0.0445/0.0470 | 1.7204/2.9765/3.1639 | 0.3060/0.3622/1.5282 |

- **single** appends to one session. At 100,000 starting solves, the
  median total improved 5.93×. The first run measured 1.7307 to 0.2889 ms.
- **split** appends to the newer of two equal sessions, placed first.
  **many** starts with 100 sessions of 1,000 solves, the newest first.
  In both, a chronological append lands before older rows in the raw array.
- **inactive** appends to 1,000 active 3×3 solves while 99,000 4×4 solves
  remain unchanged. Reusing the other event avoids scanning those rows.
- **review** toggles the first solve's review flag. **penalty** alternates
  DNF and +2 on the last solve. **undo** removes the final solve.

For a dense single session, the prior dashboard and sender each built a
new N-element array of references. The shared view borrows the source
array, avoiding both additional arrays. This counts logical references,
with no measurement of heap bytes or garbage collector activity.
Density checks, patch detection and worker array copies still take linear
time on the changed group. Multiple nonempty sessions require a joined
array. Sparse data uses the slower flattening fallback.

This synthetic benchmark excludes the React state update, render, actual
thread scheduling, storage and networking. Tail measurements vary with
machine load. In the first run, for example, split-session p99 totals were
43.8109 and 5.0092 ms. These results cannot predict production frame times.

## Private worker arrays

Run `npm ci` and `npm run benchmark:worker-buffers` with
[275bff1](https://github.com/ameyg24/cubeboxtimer/commit/275bff1bf4aab61301e357578c6b8f4141d08d48)
available in local Git history. The [runner](../../scripts/recordPatchBench.sh)
extracts the previous worker and sender. Both revisions use the same
C++20/Wasm record engine. The new worker [takes ownership on first
edit](overview.md#versioned-updates), then reuses the array for bounded
changes to one event.

The [benchmark](../../scripts/recordPatchBench.ts) alternates execution
order on seed-42 synthetic histories, warms up with five edits and measures
501 pairs per scenario. It checks each one-row update and full response
for exact equality, including the dataset version. Initial and final
records must also match full chronological replay.

**Apply** measures the worker handling an already cloned patch, including
validation and record cache notification. **Total** starts at sender range
detection and includes cloning the update, applying it, cloning a query,
computing the records and cloning the response. Times are nearest-rank
p50 / p95 / p99 in milliseconds on an Apple M4 with Node 24.13.0.

| Starting solves and edit | Prior apply | Reused apply | Prior total | Reused total |
|---|---:|---:|---:|---:|
| 1000 ordered | 0.0018/0.0031/0.0062 | 0.0013/0.0025/0.0066 | 0.0403/0.0490/0.0627 | 0.0397/0.0462/0.0546 |
| 25000 ordered | 0.0204/0.0305/0.0610 | 0.0013/0.0015/0.0031 | 0.0980/0.1107/0.1415 | 0.0782/0.0831/0.0938 |
| 100000 ordered | 0.0638/0.0767/0.9497 | 0.0013/0.0019/0.0040 | 0.2140/0.2275/1.1081 | 0.1503/0.1574/0.1660 |
| 100000 interleaved | 0.1332/0.1917/1.7307 | 0.0330/0.0367/0.0546 | 0.2927/0.3749/1.8970 | 0.1920/0.2192/0.3025 |
| 100000 review | 0.1222/0.1406/1.1316 | 0.0010/0.0015/0.0032 | 0.2782/0.3072/1.2962 | 0.1568/0.1627/0.1903 |
| 100000 penalty | 0.1210/0.1405/1.1897 | 0.0012/0.0023/0.0052 | 0.2722/0.3007/1.3545 | 0.1516/0.1659/0.1907 |
| 100000 undo | 0.0568/0.0699/0.0748 | 0.0009/0.0012/0.0022 | 0.2141/0.2302/0.2535 | 0.1570/0.1646/0.1818 |

Ordered appends grow the physical tail. Interleaved appends insert at
the chronological end but before an older session in the array. Review
toggles the first solve's flag, penalty alternates DNF and +2 on the last
solve, and undo removes the last solve.

For 100,000 starting solves, the median total for ordered appends fell
29.8%. A separate run measured 0.2123 to 0.1460 ms. This workload supplies untracked arrays,
so range detection scans row identities and middle insertions can move the entire
suffix. The 1,000-solve case showed little change. These in-process
measurements exclude React state changes, session preparation, scheduling
across threads, rendering and storage. Tail values vary with machine load
and garbage collection.

### First-write costs

A separate pass counts changes of event array identity starting with
100,000 solves. Over 501 ordered appends the prior worker replaced the
array 501 times. The new worker replaced it once. An array can grow its
backing storage without changing identity, so this count cannot measure
heap bytes or all allocations.

To expose startup costs, the same command times the patch functions
directly on a fresh 100,000-row snapshot for each pair. It uses five
warm-ups and 501 measured pairs and checks both resulting datasets for
equality. Each row reports p50 / p95 / p99 in milliseconds. These timings
exclude message handling, cloning and record computation.

| Append after initialization | Prior | Private array |
|---|---:|---:|
| Write 1 | 0.0622/0.0745/0.0869 | 0.0626/0.0750/0.8472 |
| Write 2 | 0.0625/0.0746/0.9535 | 0.0911/0.1054/0.9133 |
| Write 3 | 0.0615/0.0736/0.9107 | 0.0002/0.0003/0.0006 |

The first edit still copies the group and the second was slower on this
host, consistent with a backing-store resize. The third reused the array
and approached timer overhead. Workloads that repeatedly reinitialize
the dataset may see little benefit.

## From session edits to record replies

Run `npm ci` and `npm run benchmark:solve-edits` with
[65b37c2](https://github.com/ameyg24/cubeboxtimer/commit/65b37c243f9622d3c7a75fcac64b6401ba871408)
in local Git history. The [runner](../../scripts/solveEditBench.sh) extracts
the earlier projection and patch builder into a temporary directory.
The [benchmark](../../scripts/solveEditBench.ts) reproduces the old hook's
spread, map and filter operations and compares them with the new session
helpers. Each side has its own copy of the same worker core and Wasm engine.

Both sides start with the same seed-42 synthetic solves. After initialization
and ten warm-ups, each workload alternates execution order for 301 pairs.
The harness compares every patch and record reply, then checks the initial
and final records against full chronological TypeScript replay outside the
timer. Sender time includes the immutable array edit, projection and patch
construction. Total time also includes cloning the update, query and reply,
applying the patch and computing records. These in-process measurements
exclude React rendering, storage, browser scheduling and actual thread hops.

Append extends the history. Penalty alternates DNF and +2 on the last solve.
Undo removes the last solve. Split appends to the first of two equally sized
sessions. Batch appends the same reference twice before sending. At the time of
this measurement both used the full positional scan. The merged-session
benchmark below isolates the later change.

### Local latency

Apple M4, Node 24.13.0. Each cell reports nearest-rank p50 / p95 / p99
in microseconds. Counts are starting solves.

| Workload | Prior sender | New sender | Prior total | New total |
|---|---:|---:|---:|---:|
| 1000 append | 5.00/9.04/22.08 | 2.79/7.83/24.21 | 45.46/59.67/88.46 | 43.42/56.62/152.71 |
| 25000 append | 76.88/97.21/851.25 | 21.83/33.04/65.29 | 132.54/156.63/909.33 | 76.54/89.38/121.96 |
| 100000 append | 283.08/468.83/2500.79 | 71.58/137.04/1066.87 | 345.58/533.17/2568.83 | 133.87/202.46/1132.96 |
| 100000 penalty | 678.96/735.88/1944.38 | 60.87/117.25/241.67 | 741.62/817.54/2018.71 | 124.21/188.13/315.96 |
| 100000 undo | 867.08/1438.50/2847.58 | 65.58/124.21/1500.46 | 937.29/1537.54/2920.08 | 134.29/202.29/1569.12 |
| 100000 split | 291.96/404.29/2753.79 | 237.29/325.54/1949.33 | 386.92/556.92/2869.67 | 333.83/418.33/2048.79 |
| 100000 batch | 442.37/1415.92/2572.25 | 236.83/803.29/1890.42 | 506.12/1484.25/2645.13 | 300.46/875.33/1968.46 |

At 100,000 starting solves, median total append time fell 61.3%, from
345.58 to 133.87 µs. A separate run measured 340.79 to 130.96 µs.
The new path avoids repeated scans but still copies the session array.
Merging sessions also copies the other rows. At 1,000 solves the median
difference was small and total p99 increased in the table above. Split
p99 also increased in the repeat run. The fourth slowest observation sets
p99, so garbage collection and host load can move it substantially.

### Whole-process sender profile

On macOS, run `npm run profile:solve-edits`. Four process pairs alternate
order under `/usr/bin/time -l`. Each starts at 100,000 synthetic solves,
appends 2,000 more, validates every patch and compares the final array with
the input history. Each column shows the median across four runs per version
on the same M4. Peak footprint uses MiB.

| Version | Billion instructions retired | Billion cycles | Peak footprint |
|---|---:|---:|---:|
| prior | 14.855 | 4.058 | 294.75 |
| current | 5.738 | 2.043 | 230.09 |

These counters include Node and Vite startup, data generation, assertions
and garbage collection. They exclude worker processing. The footprint
covers the entire process and cannot isolate heap allocations per edit.

## Merged session updates

Run `npm ci` and `npm run benchmark:merged-edits`. The
[runner](../../scripts/solveEditBench.sh) needs
[854e935](https://github.com/ameyg24/cubeboxtimer/commit/854e935f3016fe2d875cec83a08fd7558c3bb2e7)
in local Git history. It loads each sender with its own session helpers so
the baseline retains its direct single-session optimization. Both sides
use the same worker and C++/Wasm engine. This change affects TypeScript
patch construction.

The [benchmark](../../scripts/solveEditBench.ts) partitions seed-42 synthetic
solves evenly. The active session holds the newest solves and can appear
anywhere in the flattened view. Each label gives the starting solve count,
active position and number of sessions. Penalty alternates DNF and +2 on
the latest solve. Undo removes it. Batch appends the same reference twice.

After ten warm-ups the harness measures 301 alternating pairs per workload.
It checks patch offsets and sizes, compares every patch and record reply,
and verifies the initial and final records against full TypeScript replay.
Sender time covers the immutable edit, projection and patch construction.
Total time ends after applying the cloned patch and cloning the record
reply. This local Node 24.13.0 run on an Apple M4 excludes persistence,
React rendering and actual thread scheduling. Cells show nearest-rank
p50 / p95 / p99 in microseconds.

| Solves / active session and edit | Prior sender | New sender | Prior total | New total |
|---|---:|---:|---:|---:|
| 1000 / 1 of 2 append | 4.62/6.83/10.75 | 3.54/6.29/10.50 | 43.92/53.25/60.04 | 42.92/53.12/69.21 |
| 25000 / 1 of 2 append | 52.46/66.83/135.46 | 28.04/39.79/66.75 | 115.42/138.42/206.37 | 91.67/110.04/128.42 |
| 100000 / 1 of 2 append | 204.08/263.71/1446.17 | 105.92/126.46/1356.17 | 298.21/360.58/1553.17 | 198.88/222.67/1454.12 |
| 100000 / 1 of 1 append | 66.04/83.58/1036.42 | 66.79/82.13/175.12 | 127.25/150.21/1102.21 | 127.87/146.12/242.17 |
| 100000 / 1 of 10 append | 170.00/229.50/674.54 | 69.54/110.13/1414.83 | 282.25/323.29/1401.75 | 182.12/210.87/1544.67 |
| 100000 / 1 of 100 append | 183.83/212.92/1344.54 | 82.71/103.83/192.67 | 301.08/331.21/1474.58 | 200.54/221.83/312.71 |
| 100000 / 2 of 2 append | 195.83/257.04/2524.33 | 106.08/141.50/1317.75 | 252.08/314.50/2593.62 | 162.71/201.08/1380.25 |
| 100000 / 6 of 10 append | 171.96/206.33/309.54 | 73.21/89.50/1121.50 | 252.12/293.71/399.83 | 154.54/178.75/1209.92 |
| 100000 / 1 of 2 penalty | 227.00/343.92/1450.12 | 115.71/184.62/1213.54 | 2799.75/3981.29/4817.42 | 2636.00/3892.92/4877.54 |
| 100000 / 1 of 2 undo | 231.83/1356.62/1895.42 | 119.63/250.21/2209.17 | 2528.00/3966.50/5585.58 | 2353.67/3659.71/5611.17 |
| 100000 / 1 of 2 batch | 265.75/533.79/2941.50 | 208.37/452.33/2195.79 | 359.79/640.92/3052.25 | 302.54/588.13/2319.42 |

For an append to the first of two sessions at 100,000 solves, median
total time fell 33.3%, from 298.21 to 198.88 µs. A separate run measured
311.79 to 208.79 µs. The one-session control barely changed. The sender
still copies all merged rows, and a non-tail penalty or undo can force
the worker to compare the chronological history again.

The fourth slowest sample determines p99. Some tails grew, especially
when appending to the sixth of ten sessions. That workload also showed a
higher p99 on the repeat run. The data support a median improvement for
multi-session appends, with no uniform tail-latency guarantee.

### CPU and memory for two sessions

Run `npm run profile:merged-edits` on macOS. Four pairs alternate process
order under `/usr/bin/time -l`. Each process starts with two 50,000-solve
sessions, appends 2,000 times to the first session, checks every patch
and verifies the final arrays. Values are medians of four process totals
per version, including Node startup, Vite, input generation, validation
and garbage collection. The worker is excluded.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 11.989 | 3.292 | 239.63 |
| current | 6.830 | 2.449 | 246.50 |

Retired instructions fell 43.0% and cycles fell 25.6%. Median peak
process footprint rose slightly. These counters cannot isolate the
memory cost of the weak map or measure individual allocations.

## Correcting the newest solve

A user can change a penalty or undo the latest solve in the first session
even when older sessions follow it. Previously the worker sorted the
history again to find the chronological position. It now checks the
displaced solve against the two latest timestamps. If the timestamp
uniquely identifies the newest solve, the worker rewinds the existing
C++/Wasm stream by one solve. The TypeScript worker changed in this
experiment. Both versions use the same Wasm binary.

Run `npm ci` and `npm run benchmark:corrections` with
[966f804](https://github.com/ameyg24/cubeboxtimer/commit/966f8046a11d3d53d885a12128fe44b5f9536627)
available in local Git history. The [runner](../../scripts/solveEditBench.sh)
loads the prior worker and sender from that revision.
The [benchmark](../../scripts/solveEditBench.ts) alternates execution order
for 301 measured pairs after ten warm-ups. It checks patch positions and
sizes, compares every patch and reply, and compares initial and final
records with full chronological TypeScript replay outside the timers.

The first session contains the newest half of the seed-42 synthetic solves
in two-session cases. Penalty alternates DNF and +2 on its last solve.
Undo removes successive solves there. The tied control gives adjacent
pairs the same timestamp. Single-session edits and two-session appends
already used incremental updates.

### Paired correction latency

Local Apple M4, Node 24.13.0. Values are nearest-rank p50 / p95 / p99 in
microseconds. Query measures the worker's record request alone. Total
starts before copying the immutable session array and ends after cloning
the record reply. It includes projection, patching and query execution.
It excludes React rendering, persistence and cross-thread scheduling.

| Starting solves / active session and edit | Prior query | New query | Prior total | New total |
|---|---:|---:|---:|---:|
| 2000 / 1 of 2 penalty | 49.13/65.67/90.46 | 8.04/15.13/23.00 | 93.62/115.58/141.62 | 51.12/72.04/104.25 |
| 25000 / 1 of 2 penalty | 511.83/599.75/1549.92 | 10.54/17.04/21.00 | 594.08/705.46/1862.04 | 92.21/125.04/175.71 |
| 100000 / 1 of 2 penalty | 2117.46/3632.08/4718.17 | 12.88/27.12/73.29 | 2294.00/4083.62/5151.04 | 183.42/295.17/2637.04 |
| 2000 / 1 of 2 undo | 50.63/57.04/63.00 | 10.29/14.21/19.46 | 92.29/102.29/133.25 | 51.83/62.04/80.75 |
| 25000 / 1 of 2 undo | 511.62/696.83/1016.46 | 10.25/16.75/24.08 | 615.79/893.79/2298.21 | 104.08/180.21/373.71 |
| 100000 / 1 of 2 undo | 2010.71/2455.87/3767.62 | 11.58/18.00/22.63 | 2220.33/3581.50/4742.25 | 212.42/294.92/1743.00 |
| 100000 / 1 of 2 append | 3.21/4.33/7.42 | 2.54/3.42/4.67 | 192.21/271.71/1289.21 | 196.63/223.67/1444.92 |
| 100000 / 1 of 1 penalty | 6.79/8.71/11.54 | 6.71/8.62/12.42 | 126.00/201.87/1059.25 | 127.17/189.04/631.37 |
| 100000 / 1 of 1 undo | 9.29/17.96/40.96 | 9.21/17.62/45.92 | 128.58/197.00/587.00 | 127.83/387.87/1103.96 |
| 100000 / 1 of 2 penalty tied | 2135.08/2892.08/4379.87 | 2187.08/2695.62/4377.79 | 2322.00/3378.12/4625.46 | 2373.75/3997.46/5812.67 |

At 100,000 solves across two sessions, median total penalty time fell
92.0% from 2294.00 to 183.42 µs. Undo fell 90.4% from 2220.33 to 212.42 µs.
A separate run measured 2219.67 to 180.25 µs for penalties and
2308.08 to 218.79 µs for undo.

The worker at this revision used a stable sort for a tied maximum. That
control was slightly slower here, as was the median two-session append.
Single-session medians changed little and some p99 values increased.
The fourth slowest sample sets p99, so a few pauses can move it. Even
on a successful rewind, copying the session view and shifting rows on
a middle deletion can still take linear time.

### Process counters for corrections

Run `npm run profile:corrections` on macOS. Four pairs of processes
alternate order under `/usr/bin/time -l`. Each starts with 100,000
synthetic solves across two sessions, changes the newest penalty 500
times, then undoes 500 solves. The runner checks full replay at startup
and after each phase. Each value is the median of four processes.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 73.734 | 12.525 | 456.57 |
| current | 11.959 | 3.411 | 347.48 |

Retired instructions fell 83.8%, cycles fell 72.8% and peak footprint
fell 23.9%. These process totals include Node and Vite startup, data
generation, sender and worker code, validation and garbage collection.
The footprint measures the entire process and cannot isolate allocations
for one correction.

## Stable replay for tied timestamps

When two solves share a time, the earliest in session order wins an equal
record. The TypeScript worker now checks whether a patch touches a
contiguous group containing every solve at the latest timestamp.
If so, it can replay just the affected suffix in stable order. Both
versions run the same C++/Wasm kernel.

Run `npm ci` and `npm run benchmark:ties` with
[4b3e3d7](https://github.com/ameyg24/cubeboxtimer/commit/4b3e3d7f5992633141be466dc69a8e5908687272)
in local Git history. The [runner](../../scripts/solveEditBench.sh)
extracts the prior worker and sender. The [benchmark](../../scripts/solveEditBench.ts)
uses seed-42 synthetic solves with a shared timestamp for each group
of consecutive rows. Labels show starting solve count, active session
position, operation and group size. In two-session runs the newest half
comes first. The separated control moves one member of the newest pair
to the opposite end of that session.

Penalty alternates DNF and +2 on the last active solve. Undo successively
deletes that solve, so pairs alternate between tied and unique maxima.
The append workload starts a new timestamp every eight solves. The
harness checks every patch and reply against the baseline and compares
initial and final records with full chronological TypeScript replay.

### Latency with repeated timestamps

Each cell reports nearest-rank p50 / p95 / p99 in microseconds from
301 pairs after ten warm-ups, alternating order on an Apple M4 with Node
24.13.0. Query measures the worker record request. Total covers the
immutable session edit through the cloned reply, including projection,
patch application and the query. This in-process test excludes browser
scheduling, rendering, persistence and actual thread hops.

| Solves / active session and workload | Prior query | New query | Prior total | New total |
|---|---:|---:|---:|---:|
| 2000 / 1 of 2 penalty group 2 | 50.46/63.08/71.12 | 8.00/13.58/17.17 | 96.37/112.92/121.21 | 53.33/66.75/82.25 |
| 25000 / 1 of 2 penalty group 2 | 546.62/637.92/1502.83 | 11.12/15.58/28.08 | 631.83/750.79/1586.58 | 96.21/119.29/140.67 |
| 100000 / 1 of 2 penalty group 2 | 2134.38/2620.50/3901.62 | 12.58/19.46/24.87 | 2315.25/2954.21/4412.71 | 183.08/250.92/1781.33 |
| 100000 / 1 of 2 penalty group 1 | 8.79/12.67/23.71 | 8.17/11.96/19.04 | 160.58/250.87/1790.33 | 165.46/256.21/1421.17 |
| 100000 / 1 of 2 penalty group 8 | 2134.54/3023.37/3958.29 | 11.54/17.00/24.29 | 2318.79/3497.08/4208.62 | 186.38/257.29/1420.96 |
| 100000 / 1 of 2 penalty group 100 | 2146.04/2632.13/4441.54 | 9.46/13.58/20.04 | 2332.08/2992.71/5178.83 | 187.42/248.63/1697.29 |
| 100000 / 1 of 2 penalty group 2000 | 2242.00/2620.62/3830.75 | 2332.83/2869.46/3772.75 | 2429.42/3488.88/4126.96 | 2519.00/3076.58/3977.62 |
| 100000 / 1 of 2 undo group 2 | 2075.37/2793.96/4351.54 | 11.38/16.25/22.71 | 2279.21/3219.25/4857.42 | 226.08/336.50/2443.71 |
| 100000 / 1 of 2 append group 8 | 2291.87/2878.71/3414.38 | 5.13/11.29/13.38 | 2533.04/3207.87/3813.29 | 235.92/1743.46/3369.88 |
| 100000 / 1 of 1 penalty group 2 | 6.92/7.87/9.92 | 6.96/7.79/12.21 | 125.96/146.96/872.54 | 125.58/142.17/297.08 |
| 100000 / 1 of 2 penalty group 2 separated | 2314.21/3018.37/4419.75 | 2363.29/2945.46/4202.17 | 2509.00/3706.25/4654.79 | 2563.50/3448.62/5242.29 |

At 100,000 solves with paired timestamps in two sessions, median total
penalty time fell 92.1% from 2315.25 to 183.08 µs. Median undo time fell
90.1% from 2279.21 to 226.08 µs. A separate run measured 2488.54 to 186.62 µs
for penalties and 2331.67 to 225.21 µs for undo.

The two-session unique-time control had a slightly higher median in both
runs. Separated pairs and groups of 2,000 also took slightly longer.
They pay for a bounded check before falling back to the stable sort.
The worker caps the old tie group and pending replay at 1,024 rows each.
The sender still copies the session array. The fourth slowest sample
determines p99, which can vary with garbage collection and machine load.

### Whole-process counters for paired timestamps

Run `npm run profile:ties` on macOS. Four process pairs alternate order
under `/usr/bin/time -l`. Each starts at 100,000 synthetic solves with
paired timestamps across two sessions and applies 500 penalty edits then
500 undos. The runner checks full replay at initialization and after
each phase. The table reports the median of four processes per version.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 59.032 | 10.358 | 469.39 |
| current | 11.942 | 3.423 | 366.60 |

Retired instructions fell 79.8%, cycles fell 66.9% and peak footprint
fell 21.9%. The measurements include Node and Vite startup, synthetic
data generation, validation, sender and worker code and garbage collection.
They cannot isolate memory allocations for a single edit.

## Repairing recent solves

Run `npm run benchmark:recent-edits` with Git history including
`4a3fa64`. The benchmark compares the sender and worker from that revision
with the current pair on the same seeded synthetic data. Each row uses
10 warmups and 301 measured pairs with alternating execution order.
Every patch and reply must agree. An independent full replay checks the
first and last snapshots of each trace.

The active session comes first and contains the newest solves.
Distance zero means the newest solve, and ten back leaves ten newer solves.
Penalty updates alternate between DNF and +2. Undo removes a solve at the
specified distance each time, so the history shrinks. Tied rows use
adjacent pairs of equal timestamps.

Local Apple M4, Node 24.13.0. Each cell gives p50/p95/p99 in microseconds.
Query covers the record request alone. Total starts at the immutable edit
and includes projection, patch handling, record computation and structured
cloning through the reply. Both workers run in process, excluding browser
scheduling, storage and UI rendering.

| Initial solves / active session, edit | Prior query | Current query | Prior total | Current total |
|---|---:|---:|---:|---:|
| 2000 / 1 of 2 penalty 10 back | 55.71/84.08/117.04 | 10.71/18.79/24.21 | 103.71/146.37/254.42 | 59.25/81.50/107.25 |
| 25000 / 1 of 2 penalty 10 back | 570.58/720.42/1762.38 | 11.25/20.96/36.29 | 663.12/853.58/1972.29 | 106.42/143.79/262.96 |
| 100000 / 1 of 2 penalty 10 back | 2332.42/3123.00/3965.92 | 17.04/31.75/35.42 | 2537.62/3548.33/4274.33 | 200.33/289.87/1587.71 |
| 100000 / 1 of 2 penalty 0 back | 8.83/14.88/24.46 | 8.87/13.67/29.17 | 166.12/275.17/1973.38 | 167.21/243.04/1408.00 |
| 100000 / 1 of 2 penalty 1 back | 2488.50/4252.54/5432.46 | 17.17/50.17/74.17 | 2724.00/4906.08/7285.33 | 230.50/498.12/2584.67 |
| 100000 / 1 of 2 penalty 100 back | 2442.04/3249.21/4001.33 | 29.71/39.54/47.71 | 2631.96/3697.83/5024.12 | 217.63/307.42/1780.46 |
| 100000 / 1 of 2 penalty 1023 back | 2496.58/3121.79/4663.54 | 199.13/253.13/281.46 | 2692.33/4037.96/4918.33 | 396.58/515.33/2770.46 |
| 100000 / 1 of 2 penalty 1024 back | 2552.87/3959.17/4545.38 | 2646.21/3449.88/4608.25 | 2752.25/4233.08/4843.17 | 2854.12/3981.00/4968.71 |
| 100000 / 1 of 2 undo 10 back | 2303.79/2802.79/3838.13 | 15.54/25.21/30.12 | 2535.37/3410.54/4334.00 | 239.37/322.25/1655.00 |
| 100000 / 1 of 1 penalty tied 10 back | 1299.46/2139.79/4839.54 | 13.54/38.38/59.62 | 1459.21/2510.83/5233.79 | 165.33/367.33/1635.62 |
| 100000 / 1 of 2 penalty tied 10 back | 2308.58/2960.67/3809.75 | 2486.63/3081.12/4045.87 | 2522.17/3665.62/4157.62 | 2678.92/3287.50/4251.33 |
| 100000 / 1 of 1 penalty 10 back | 1178.21/1542.63/2111.08 | 12.04/20.71/32.46 | 1317.87/1759.08/2929.50 | 142.92/209.50/452.83 |

At 100,000 solves across two sessions, ten back with unique timestamps,
median total penalty latency fell 92.1% from 2537.62 to 200.33 µs.
Median total deletion latency fell 90.6% from 2535.37 to 239.37 µs.
A repeat measured 2571.54 to 204.21 µs for penalties and 2454.63 to
228.83 µs for deletions.

The worker can replay the affected suffix up to 1,023 solves back.
At 1,024 back and for ambiguous earlier ties across sessions, it still
checks the history. Both fallback cases had higher median total latency
in both runs. Array copies and garbage collection can still affect the
tail, and only four samples per row reach or exceed p99.

### Process counters for recent edits

Run `npm run profile:recent-edits` on macOS. Each process starts with
100,000 synthetic solves split across two sessions, then applies 500
penalty changes and 500 deletions ten solves back. Full replay checks
the initial state and each phase boundary. The table gives medians from
four alternating process pairs under `/usr/bin/time -l`.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 73.974 | 13.240 | 476.28 |
| current | 12.048 | 3.899 | 346.87 |

Instructions retired fell 83.7%, cycles fell 70.6% and peak footprint
fell 27.2%. These figures include Node startup, input generation,
validation, garbage collection and both sides of the message exchange.
They describe whole processes and cannot isolate per-edit allocations.

## Recent edits with shared timestamps

Run `npm run benchmark:recent-ties` with commit `e8649e5` available locally.
The runner compares that revision's sender and worker with the current pair
on identical seeded synthetic histories. Each case alternates the order of
execution for 10 warmup pairs and 301 measured pairs. It compares every
patch and reply and checks both endpoints against full replay.

Group size is the initial number of adjacent solves per timestamp. The first
session holds the newest solves. Ten back means ten solves follow the edited
row. For pairs, distances ten and eleven target the later and earlier member
respectively. Penalties alternate between DNF and +2. Undo deletes at the
specified distance, alternating between a pair and its remaining member.
The separated case moves the earlier member away from its partner.

Local Apple M4, Node 24.13.0. Values are p50/p95/p99 in microseconds. Query
times only the record request. Total starts with the immutable session edit
and ends after cloning the reply. It includes projection and patch handling.
Both sides run in one process, excluding browser scheduling, storage and rendering.

| Initial solves / active session, edit | Prior query | Current query | Prior total | Current total |
|---|---:|---:|---:|---:|
| 2000 / 1 of 2 penalty group 2 10 back | 86.12/114.96/165.08 | 15.79/30.12/37.37 | 158.79/208.29/341.33 | 88.87/122.63/162.04 |
| 25000 / 1 of 2 penalty group 2 10 back | 850.79/915.08/1917.38 | 15.58/28.83/37.13 | 981.00/1076.42/2075.21 | 152.54/183.00/224.75 |
| 100000 / 1 of 2 penalty group 2 10 back | 3927.67/4857.88/6954.62 | 25.08/50.54/62.92 | 4229.83/5417.58/7375.79 | 343.62/497.42/2559.92 |
| 100000 / 1 of 2 undo group 2 10 back | 3798.42/3979.54/5982.58 | 27.25/36.67/51.46 | 4141.62/4346.08/6352.04 | 384.42/452.37/2612.58 |
| 100000 / 1 of 2 penalty group 2 0 back | 15.42/21.00/30.50 | 15.83/20.25/32.25 | 308.54/377.54/3215.33 | 308.00/362.75/3384.96 |
| 100000 / 1 of 2 penalty group 2 11 back | 3844.04/4219.00/6171.75 | 21.42/33.25/42.71 | 4147.29/6038.38/7195.83 | 311.21/390.00/2104.38 |
| 100000 / 1 of 2 penalty group 2 1023 back | 3746.13/5553.79/7947.88 | 300.46/348.71/379.46 | 4043.29/6140.38/8489.63 | 588.25/740.96/3769.08 |
| 100000 / 1 of 2 penalty group 2 1024 back | 3424.17/3867.63/5209.75 | 3440.75/3828.71/5218.25 | 3673.46/4143.13/5457.21 | 3696.33/5140.54/5579.33 |
| 100000 / 1 of 2 penalty group 1 110 back | 43.04/46.37/64.04 | 42.38/45.04/55.42 | 283.54/322.33/2658.12 | 291.37/325.79/1988.58 |
| 100000 / 1 of 2 penalty group 8 110 back | 3067.04/3527.33/5120.50 | 39.75/48.71/54.50 | 3333.71/3839.54/5401.46 | 285.00/348.63/1958.92 |
| 100000 / 1 of 2 penalty group 100 110 back | 2605.54/2847.21/4421.21 | 33.79/39.04/44.13 | 2821.79/3170.92/4698.62 | 243.50/294.50/1741.04 |
| 100000 / 1 of 2 penalty group 2 10 back separated | 3186.42/3715.04/5477.54 | 3246.08/3736.67/5371.96 | 3431.79/4740.67/5821.12 | 3498.42/4196.08/5970.75 |
| 100000 / 1 of 1 penalty group 2 10 back | 16.04/17.96/27.00 | 16.00/18.04/28.42 | 201.25/221.62/287.21 | 201.67/228.29/1523.87 |

For two sessions starting at 100,000 solves in pairs, ten solves back,
median total penalty latency fell 91.9% from 4229.83 to 343.62 µs.
Median total deletion latency fell 90.7% from 4141.62 to 384.42 µs.
A repeat measured 3719.75 to 285.08 µs for penalties and
4286.21 to 453.58 µs for deletions.

Both runs showed slightly higher median total times for separated pairs,
edits 1,024 solves back and the unique timestamp control. The first two
require a full history check. The control already used incremental replay.
The sender still copies the session array. Tail timings varied between
runs, especially for the ordered single session. The fourth slowest sample
determines p99. These traces do not estimate how often users encounter ties.

### Process counters for recent pairs

Run `npm run profile:recent-ties` on macOS. Four process pairs alternate
the order under `/usr/bin/time -l`. Each process starts with 100,000 solves
across two sessions with paired timestamps and performs 500 penalty edits
then 500 deletions ten solves back. It checks full replay at initialization
and after each phase. Values are medians per version.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 58.980 | 10.056 | 479.92 |
| current | 12.214 | 3.384 | 353.30 |

Instructions retired fell 79.3%, cycles fell 66.4% and peak footprint fell
26.4%. These whole-process measurements include startup, data generation,
the sender and worker, verification and garbage collection. They cannot
isolate memory use for an individual edit.

## Historical record repair

Run `npm run benchmark:historical` with Git history including `5d7cbed`.
The runner compares that revision with the current sender and worker
on identical seeded synthetic histories. Each trace alternates execution
order over 10 warmup pairs and 301 measured pairs. Every patch and reply
must match. Independent full replay checks the initial and final snapshots.

The first session holds the newest solves. Distance counts the newer
solves following the edited one. Penalties alternate between DNF and +2.
Undo deletes at a fixed distance from the newest solve as the history
shrinks. The PB control uses a 1 ms fixture so the edited row alternates
between winning and losing the single record. The runner asserts the
winner at every step. Tied cases use adjacent timestamp pairs, with one
pair deliberately split in the separated case.

Apple M4, Node 24.13.0. Each cell reports p50/p95/p99 in microseconds.
Query includes only the record request. Total includes the immutable
session edit, projection, patch creation and handling, record computation
and structured cloning through the reply. Both sides run in process.
Browser scheduling, storage and rendering are excluded.

| Initial solves / active session, edit | Prior query | Current query | Prior total | Current total |
|---|---:|---:|---:|---:|
| 10000 / 1 of 2 penalty 4096 back | 907.92/991.58/1054.96 | 27.63/38.08/46.92 | 970.96/1093.87/1193.87 | 89.96/119.62/157.96 |
| 25000 / 1 of 2 penalty 4096 back | 1240.08/1434.75/2210.33 | 26.37/41.08/52.29 | 1327.83/1558.00/3966.50 | 111.79/144.88/190.62 |
| 100000 / 1 of 2 penalty 4096 back | 2758.58/3106.42/4321.21 | 30.08/42.17/50.50 | 2936.33/4240.33/4736.42 | 202.21/260.50/1615.08 |
| 100000 / 1 of 2 undo 4096 back | 2810.87/4107.33/6001.71 | 38.04/55.21/89.83 | 3031.92/4409.37/6226.21 | 245.88/430.71/1945.75 |
| 100000 / 1 of 2 penalty 10 back | 10.75/17.75/32.17 | 9.42/15.87/28.50 | 169.08/242.96/1463.17 | 166.21/225.12/1335.08 |
| 100000 / 1 of 2 penalty 1023 back | 176.75/198.92/224.67 | 177.38/200.08/217.62 | 337.83/396.38/4025.58 | 339.29/387.50/1627.08 |
| 100000 / 1 of 2 penalty 1024 back | 2322.67/2890.42/4233.92 | 29.54/43.50/56.88 | 2515.04/3929.00/4470.62 | 205.71/292.67/1562.25 |
| 100000 / 1 of 2 penalty 16384 back | 5259.21/5995.38/7436.13 | 33.25/48.92/52.37 | 5442.83/6860.21/8185.04 | 211.54/303.75/1706.83 |
| 100000 / 1 of 2 penalty 32768 back | 8526.75/10273.67/11455.50 | 37.87/52.54/76.92 | 8720.29/10604.04/12338.75 | 218.17/325.08/1840.17 |
| 100000 / 1 of 2 penalty 4096 back PB | 2831.79/3474.13/5030.92 | 695.37/793.29/820.71 | 3020.04/4331.13/5255.50 | 877.62/1046.46/2564.13 |
| 100000 / 1 of 2 penalty tied 4096 back | 2769.21/3518.87/4968.83 | 29.46/42.04/59.50 | 2949.38/4353.17/6992.46 | 196.25/260.13/1580.37 |
| 100000 / 1 of 2 penalty tied 4096 back separated | 2944.29/3302.13/4428.37 | 3442.04/3924.04/5191.13 | 3129.25/4366.00/4794.46 | 3620.96/4551.75/5427.08 |
| 100000 / 1 of 1 penalty 4096 back | 1738.04/2653.54/3450.58 | 27.37/40.08/53.08 | 1869.42/3057.46/3793.92 | 152.63/208.92/280.00 |

At 100,000 solves across two sessions, 4,096 solves back with unique
timestamps, median total penalty latency fell 93.1% from 2936.33 to 202.21 µs.
Median total deletion latency fell 91.9% from 3031.92 to 245.88 µs.
A repeat measured 3002.42 to 201.58 µs for penalties and
3025.42 to 240.21 µs for deletions.

The PB control still replays the entire suffix but avoids re-sorting.
Separated pairs require a full check and had higher median total latency
in both runs. At 1,023 back the existing queue still replays 1,024 rows.
That can take longer than checking just the affected windows for an older
edit. These measurements do not establish an optimal crossover or how
often users change records. Tail timings can vary with garbage collection.

### Process counters for historical corrections

Run `npm run profile:historical` on macOS. Four process pairs alternate
the order of the two versions under `/usr/bin/time -l`. Each starts at
100,000 synthetic solves across two sessions and applies 500 penalty
edits followed by 500 deletions, all 4,096 solves back. Full replay checks
initialization and each phase boundary. Values are medians per version.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 84.742 | 15.547 | 626.08 |
| current | 12.531 | 3.583 | 356.62 |

Retired instructions fell 85.2%, cycles fell 77.0% and peak footprint fell
43.0%. The counters include startup, synthetic input generation, validation,
garbage collection and both sides of the worker exchange. Peak footprint
describes the whole process and cannot isolate memory allocated per edit.

## Measuring the replay crossover

Run `npm run benchmark:record-crossover`. Two independent C++/Wasm streams
start with the same 5,000 seeded synthetic solves. One rewinds and pushes
the entire suffix. The other checks the affected windows and replays the
suffix if a record could change. Distance counts newer solves. The penalty
trace alternates DNF and +2. The deletion trace shrinks at each step.
The winner trace uses a 1 ms solve so every penalty change switches the
single record holder. The harness checks that switch, compares every
snapshot and checks the endpoints against full replay.

Each row reports median **suffix / repair** time in microseconds on an
Apple M4 with Node 24.13.0. Each trace alternates execution order for
40 warmup pairs and 501 measured pairs. Timing excludes array mutation,
worker planning, snapshot creation and validation. The command also
prints p95 and p99.

| Solves back | Penalty | Deletion | Winner changes |
|---|---:|---:|---:|
| 100 | 18.71 / 21.04 | 24.37 / 26.83 | 19.29 / 21.54 |
| 112 | 21.17 / 20.58 | 25.13 / 25.62 | 20.54 / 22.79 |
| 128 | 24.33 / 22.42 | 28.12 / 25.96 | 23.50 / 25.37 |
| 144 | 26.00 / 21.96 | 30.46 / 25.96 | 25.92 / 28.13 |
| 160 | 27.83 / 21.17 | 33.04 / 26.88 | 28.58 / 29.92 |
| 192 | 33.67 / 21.12 | 37.04 / 25.62 | 33.42 / 36.92 |
| 256 | 44.25 / 21.21 | 47.38 / 26.54 | 43.37 / 47.33 |
| 512 | 84.75 / 22.08 | 88.58 / 26.83 | 84.08 / 87.21 |
| 1023 | 171.75 / 23.17 | 171.58 / 26.04 | 165.67 / 169.83 |

In two runs the first sampled distance where repair won on median was
112 for penalties and 128 for deletions. Suffix replay won at every
sampled distance for winner changes. The worker uses 160 as a conservative
starting point for repair, allowing for the extra cost of checking queued
rows. That cutoff depends on hardware, runtime and workload.

## Choosing replay for queued edits

Run `npm run benchmark:worker-crossover` with `e6e25ef` available locally.
The runner alternates that revision and the current worker on identical
synthetic histories for 10 warmup and 301 measured pairs. Every patch and
reply must match. Full replay checks the first and last snapshots.

The first session contains the newest solves. Undo removes a solve at the
given distance on each step. The PB trace forces the single record to
change on every step. Tied timestamps occur in adjacent pairs.
Cells show p50/p95/p99 in microseconds on an Apple M4 with Node 24.13.0.
Query times the worker record request. Total runs from the immutable edit
through the cloned reply, including projection, patch handling and query.
Both sides run in process. Browser scheduling, storage and UI rendering
are excluded.

| Initial solves / active session, edit | Prior query | Current query | Prior total | Current total |
|---|---:|---:|---:|---:|
| 5000 / 1 of 2 penalty 1023 back | 176.17/213.37/263.50 | 29.04/42.96/52.50 | 234.87/288.08/457.13 | 87.79/115.50/282.58 |
| 25000 / 1 of 2 penalty 1023 back | 182.29/457.54/1175.54 | 30.29/89.13/251.54 | 280.42/937.58/2816.75 | 127.25/664.17/2141.46 |
| 100000 / 1 of 2 penalty 1023 back | 167.33/189.83/214.54 | 25.79/33.75/42.75 | 325.62/368.33/1392.46 | 178.46/205.00/1271.92 |
| 100000 / 1 of 2 undo 1023 back | 176.21/214.63/268.75 | 32.08/42.71/63.92 | 364.21/572.63/2853.08 | 220.87/302.46/378.92 |
| 100000 / 1 of 2 penalty 10 back | 9.00/15.96/26.96 | 8.92/17.25/25.42 | 157.38/346.71/1455.96 | 158.63/337.46/1217.38 |
| 100000 / 1 of 2 penalty 128 back | 26.42/30.33/35.50 | 26.96/30.13/35.67 | 180.58/287.54/1434.75 | 175.67/284.87/1901.04 |
| 100000 / 1 of 2 penalty 159 back | 31.17/32.58/35.46 | 32.38/35.83/45.87 | 186.42/245.25/1704.83 | 181.88/270.96/1895.88 |
| 100000 / 1 of 2 penalty 160 back | 32.75/44.37/51.67 | 25.46/33.04/47.00 | 186.08/369.96/1726.17 | 177.67/348.50/1383.46 |
| 100000 / 1 of 2 penalty 192 back | 36.17/37.71/43.25 | 24.33/29.50/36.58 | 183.46/207.88/1266.38 | 171.79/186.37/1204.25 |
| 100000 / 1 of 2 penalty 256 back | 46.42/48.83/53.83 | 23.33/26.54/35.37 | 195.42/230.42/1870.83 | 171.79/227.17/1297.17 |
| 100000 / 1 of 2 penalty 512 back | 86.21/103.08/117.50 | 24.96/31.79/38.79 | 236.75/416.13/1327.25 | 176.04/347.67/1240.67 |
| 100000 / 1 of 2 penalty 1024 back | 23.92/28.50/36.50 | 23.21/26.79/30.46 | 174.88/198.37/1072.54 | 173.08/197.25/1283.12 |
| 100000 / 1 of 2 undo 160 back | 37.54/46.96/66.38 | 30.79/39.33/52.83 | 228.17/323.75/512.38 | 223.71/521.13/2390.08 |
| 100000 / 1 of 2 penalty 512 back PB | 86.71/103.25/115.92 | 89.33/103.04/129.79 | 240.50/391.96/1347.92 | 242.08/413.67/1527.96 |
| 100000 / 1 of 2 penalty tied 512 back | 86.21/97.17/113.75 | 24.29/30.42/42.42 | 236.63/261.75/1340.96 | 175.21/195.75/1177.33 |
| 100000 / 1 of 1 penalty 160 back | 32.08/36.33/46.46 | 26.33/31.42/42.17 | 147.33/180.08/237.96 | 140.67/161.83/1316.08 |
| 100000 / 1 of 1 penalty 1023 back | 170.13/196.29/211.33 | 28.46/37.12/43.92 | 285.71/338.38/1135.21 | 149.21/177.71/1059.50 |
| 100000 / 1 of 2 append 0 back | 3.29/4.79/10.50 | 2.87/4.83/9.04 | 197.08/268.08/1443.42 | 201.58/239.38/1449.33 |

On two sessions starting with 100,000 solves, editing 1,023 solves back
with unique timestamps reduced median total penalty latency by 45.2%
from 325.62 to 178.46 µs. Median total deletion latency fell 39.4%
from 364.21 to 220.87 µs. A repeat measured 343.33 to 192.25 µs for
penalties and 363.62 to 219.08 µs for deletions.

At 160 back the median total improved for both penalties and deletions
in both runs. The append and forced PB controls were slightly slower on
median. Total p99 varied across runs and sometimes increased even where
the median improved. Immutable copies and response cloning still contribute
to total time. The traces do not estimate production edit frequencies.

### Process counters for queued edits

Run `npm run profile:worker-crossover` on macOS. The runner alternates
versions over four process pairs under `/usr/bin/time -l`. Starting at
100,000 synthetic solves across two sessions, each process applies 500
penalty edits and 500 deletions at a distance of 1,023. Full replay checks
initialization and both phase boundaries.

| Version | Billion instructions retired | Billion cycles | Peak footprint (MiB) |
|---|---:|---:|---:|
| prior | 14.954 | 4.304 | 402.30 |
| current | 12.560 | 3.609 | 355.30 |

Median instructions retired fell 16.0%, cycles fell 16.1% and peak
footprint fell 11.7%. These measurements include Node startup, fixture
generation, validation, garbage collection, sender and worker code. They
cannot isolate the memory cost of a single edit.
