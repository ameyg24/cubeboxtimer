import { deepStrictEqual, ok } from "node:assert";
import { performance } from "node:perf_hooks";
import { computeRecordHistory, type TimedSolve } from "../src/analytics/records";
import { createRecordStream } from "../src/analytics/recordStream";
import { history } from "./rollingData";

const root = process.env.RECORD_KERNEL_BASELINE;
if (!root) throw Error("Run npm run benchmark:record-kernel");
const prior: typeof import("../src/analytics/recordStream") = await import(`${root}/recordStream.ts`);
type Factory = typeof createRecordStream;
const factories = [prior.createRecordStream, createRecordStream];
function replay(create: Factory, input: TimedSolve[]) {
  const stream = create();
  if (!stream) throw Error("Missing Wasm record kernel");
  for (const solve of input) stream.push(solve);
  return stream;
}

function timings(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(p => values[Math.ceil(p * values.length) - 1].toFixed(4)).join("/");
}

function compare(label: string, count: number, task: (create: Factory) => () => unknown, oracle: unknown) {
  const calls = factories.map(task);
  const samples: number[][] = [[], []];
  for (let i = 0; i < count + 5; ++i) {
    const results: unknown[] = [];
    for (const index of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      const result = calls[index]();
      const elapsed = performance.now() - start;
      if (i >= 5) samples[index].push(elapsed);
      results[index] = result;
    }
    deepStrictEqual(results[0], results[1]);
    if (i === 0 || i === count + 4) deepStrictEqual(results[1], oracle);
  }
  ok(samples.every(s => s.length === count));
  process.stdout.write(`| ${label} | ${count} | ${timings(samples[0])} | ${timings(samples[1])} |\n`);
}

const data: TimedSolve[] = history(100000).map((solve, i) => ({ ...solve, id: String(i), localCreatedAt: i }));
for (const n of [256, 1000, 100000]) {
  const input = data.slice(0, n);
  compare(`Replay ${n}`, 101, create => () => replay(create, input).snapshot(), computeRecordHistory(input));
}
