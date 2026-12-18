# Measuring incremental analytics delivery

Run `npm run benchmark:delivery` after `npm ci`. The [paired benchmark](../../scripts/deliveryBench.ts)
runs two independent worker cores with the same incremental C++ record engine.
The only difference is how the next dataset reaches each core. One receives
all rows and the other receives the changed range.

Each trial appends one synthetic 3×3 solve to an ordered history. The harness
alternates execution order and checks every version, current mark and record
event for exact equality. It initializes both cores, warms up with five
appends and measures 101 more per starting size. Percentiles use nearest rank.

## Results on Apple M4 with Node 24.13.0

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
