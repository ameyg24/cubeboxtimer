import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { history } from "./rollingData";
import { computeRecordHistory, toChronological } from "../src/analytics/records";
import type { RecordHistoryResult, TimedSolve } from "../src/analytics/records";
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
  const full: number[] = [], incremental: number[] = [];
  for (let i = 0; i < 24; i++) {
    // New objects on every delivery. Exclude message transport from both paths.
    const input = solves.slice(0, count + i + 1).map(s => ({ ...s }));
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
  process.stdout.write(`${count} solves | median append (ms) full ${before.toFixed(3)}, incremental ${after.toFixed(3)}, ${(before/after).toFixed(2)}x\n`);
}

for (const size of [1000, 100000, 1000000]) compare(size);
