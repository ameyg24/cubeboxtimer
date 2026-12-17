import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { history } from "./rollingData";
import { computeRecordHistory, toChronological } from "../src/analytics/records";
import type { RecordHistoryResult, TimedSolve } from "../src/analytics/records";
import { createRecordStream } from "../src/analytics/recordStream";
import { createRecordCache } from "../src/worker/recordCache";

const now = () => performance.now();
function median(samples: number[]) {
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

function compare(count: number) {
  const solves = history(count + 24).map((solve, i) => ({
    ...solve, id: String(i), localCreatedAt: i,
  }));
  const cache = createRecordCache();
  const replay = (rows: TimedSolve[]) => computeRecordHistory(toChronological(rows));
  const update = (rows: TimedSolve[]) => cache.compute("3x3x3", rows);
  update(solves.slice(0, count));
  const full: number[] = [], incremental: number[] = [], clone: number[] = [];
  for (let i = 0; i < 24; i++) {
    // New objects on every delivery. Exclude message transport from both paths.
    const rows = solves.slice(0, count + i + 1);
    const start = now();
    const input = structuredClone(rows);
    if (i >= 3) clone.push(now() - start);
    const measure = (fn: typeof replay, samples: number[]): RecordHistoryResult => {
      const start = now();
      const result = fn(input);
      const ms = now() - start;
      if (i >= 3) samples.push(ms);
      return result;
    };
    const a = i % 2 ? measure(replay, full) : measure(update, incremental);
    const b = i % 2 ? measure(update, incremental) : measure(replay, full);
    deepStrictEqual(a, b);
  }
  const before = median(full), after = median(incremental);
  process.stdout.write(`${count} solves | median append (ms) full ${before.toFixed(3)}, incremental ${after.toFixed(3)}, ${(before/after).toFixed(2)}x | separate clone ${median(clone).toFixed(3)} ms\n`);
}

for (const size of [1000, 100000, 1000000]) compare(size);

// Collect steady-state kernel and PB update samples separately. Exclude
// sorting, prefix verification and snapshot copies from this microbenchmark.
function profileStream() {
  const stream = createRecordStream();
  if (!stream) throw new Error("WebAssembly unavailable");
  const input = history(110000).map((s, i) => ({ ...s, id: String(i), localCreatedAt: i }));
  const samples = new Float64Array(100000);
  for (let i = 0; i < input.length; i++) {
    const start = now();
    stream.push(input[i]);
    const elapsed = now() - start;
    if (i >= 10000) samples[i - 10000] = elapsed * 1000;
  }
  deepStrictEqual(stream.snapshot(), computeRecordHistory(input));
  samples.sort();
  const percentiles = [50, 95, 99].map(p => samples[p * 1000 - 1].toFixed(3));
  process.stdout.write(`Stream push only (µs) p50/p95/p99: ${percentiles.join("/")}\n`);
}

profileStream();
