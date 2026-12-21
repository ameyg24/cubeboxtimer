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
