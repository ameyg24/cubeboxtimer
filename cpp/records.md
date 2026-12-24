# One Wasm instance per record stream

[RecordWindows](records.hpp) tracks the best trimmed averages of 5, 12, 50
and 100 solves in fixed-capacity C++20 arrays. Previously the
[stream](https://github.com/ameyg24/cubeboxtimer/blob/4cbde12/src/analytics/recordStream.ts)
instantiated four generic kernels. Each had its own linear memory and
transferred one average per solve to TypeScript. The worker now keeps
one instance and reads an average only on a strict improvement.

## State and interface

The four window objects use 1,384 bytes in total, including ring indices
and lengths. Four double thresholds add 32 bytes. The [native tests](test.cpp)
check the 1,416-byte layout. All storage is fixed at compile time.
The [TypeScript stream](../src/analytics/recordStream.ts) still owns the
variable-length history, solve metadata and rewind positions.

- `resetRecords` accepts four surviving marks in ascending window order.
  A missing mark is −1. Zero and fractional averages are valid thresholds.
- `pushRecords` takes unsigned milliseconds and the same penalty code as
  [the generic kernel](README.md#boundary-and-failure-modes). A rejected
  arrival returns −1 before changing any window. The caller validates
  integer inputs before crossing the Wasm boundary.
- A successful push returns a mask from 0 to 15. Bits 0 through 3
  represent ao5, ao12, ao50 and ao100 respectively. An incomplete window,
  DNF or tie sets no bit. `recordBest(index)` returns the current f64 mark
  or −1 if absent. The caller emits any single first, then reads set bits
  in order.
- After reset, `seedRecords` receives the last 99 retained solves or the
  entire shorter prefix, oldest first. Distance counts down to 1 at the
  last retained solve. Only windows wider than the distance need the
  input. Seeding leaves the restored marks unchanged.

## Reproduce

From the repository root run `npm ci` and the following commands. The
benchmark extracts the previous analytics source and embedded Wasm with
`git archive`, so local history must contain
[4cbde12](https://github.com/ameyg24/cubeboxtimer/commit/4cbde123e56c69c5ae309a78869893b9a404ac99).

```sh
npm run test:cpp
npm run verify:record-kernel
npm run benchmark:record-kernel
npm run profile:records
```

The [verification script](../scripts/verifyRecordKernel.ts) explicitly
selects TypeScript sorting, bypassing automatic Wasm dispatch on long
histories. It checked 100,000 masks, each best value after every solve,
and all 128 timeline events for 399,837 complete windows. The native
suite also compares every mask and threshold to full sorting. See the
[worker replay tests](../src/worker/__tests__/recordUpdates.test.ts) for
edits, deletes, interleaved sessions and queued updates.

## Paired replay

The [benchmark](../scripts/recordKernelBench.ts) alternates execution order
for every pair on a local Apple M4 with Node 24.13.0 and Zig 0.14.1.
After five warm-up pairs per scenario it reports nearest-rank **p50 / p95 /
p99 in milliseconds per row workload**. It compares full snapshots after
each pair, outside the timer. Compilation is warm. The synthetic input uses
seed 42, including +2 penalties and DNFs, except for the improving case.

| Workload | Measured pairs | Four instances | One instance |
|---|---:|---:|---:|
| Replay 256 | 101 | 0.1576/0.1801/0.1983 | 0.0742/0.1162/0.1531 |
| Replay 1000 | 101 | 0.3708/0.4429/0.4692 | 0.2065/0.2365/0.2538 |
| Replay 100000 | 101 | 30.0164/30.6245/30.8748 | 19.1798/19.4751/20.1063 |
| Append 256 | 301 | 0.0772/0.0795/0.0809 | 0.0494/0.0519/0.0525 |
| Replace last 1 | 301 | 0.0103/0.0181/0.0235 | 0.0084/0.0141/0.0166 |
| Replace last 1000 | 301 | 0.2917/0.2978/0.3071 | 0.1694/0.1743/0.1814 |
| Improving 1000 | 101 | 0.4835/0.5788/0.7417 | 0.4654/0.4990/0.6535 |

Replay includes creating the stream, processing every solve and copying
the timeline. Append measures only batches of 256 consecutive pushes on
live streams, with snapshots taken after timing. Replacement starts from
100,000 solves and times rewind, replay and snapshot for a fixed suffix
whose first solve becomes a one-millisecond personal best.

At 100,000 solves the median replay time fell 36.1%. A separate untimed
pass wrapped the Wasm exports and counted the actual calls. The previous
stream made 400,000 pushes and four resets. The new one made 100,000
pushes, one reset and 115 reads for improved averages. Both produced
128 record events, including singles.

The four exported linear memory buffers totaled 262,144 bytes. The new
stream uses one 65,536-byte buffer, a 75% reduction. This excludes the
JavaScript heap, compiled code and other runtime overhead. The raw Wasm
module grew from 4,555 to 8,086 bytes. See the [native counter
comparison](profiling.md#native-record-detection) for a separate view.

A decreasing sequence of 1,000 clean solves triggers an improvement on
every complete window. Each push can then require four additional reads.
An earlier run measured 0.4847 ms before and 0.4876 ms after for this
case. The difference changed sign in the run above. There is no consistent
speedup for this workload. Tail measurements also vary with garbage
collection and system load. All runs exclude worker transport, sorting
by timestamp, persistent storage and UI rendering.
