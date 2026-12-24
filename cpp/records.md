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
