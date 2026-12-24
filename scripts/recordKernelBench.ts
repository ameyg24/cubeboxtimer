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

// Consecutive appends to a live stream. Keep the snapshot and comparisons
// outside the timer to resolve the steady-state cost of a batch.
function appends() {
  const batch = 256;
  const rounds = 301;
  const startAt = data.length - batch * (rounds + 5);
  const streams = factories.map(create => replay(create, data.slice(0, startAt)));
  const samples: number[][] = [[], []];
  for (let i = 0; i < rounds + 5; ++i) {
    const offset = startAt + i * batch;
    for (const side of i % 2 ? [0, 1] : [1, 0]) {
      const stream = streams[side];
      const start = performance.now();
      for (let j = offset; j < offset + batch; ++j) stream.push(data[j]);
      const elapsed = performance.now() - start;
      if (i >= 5) samples[side].push(elapsed);
    }
    deepStrictEqual(streams[0].snapshot(), streams[1].snapshot());
  }
  deepStrictEqual(streams[1].snapshot(), computeRecordHistory(data));
  process.stdout.write(`| Append ${batch} | ${rounds} | ${timings(samples[0])} | ${timings(samples[1])} |\n`);
}
appends();

for (const length of [1, 1000]) {
  const prefix = data.slice(0, -length);
  const replacement = data.slice(-length).map((s, i) => i === 0 ? { ...s, millis: 1, penalty: null } : s);
  compare(`Replace last ${length}`, 301, create => {
    const stream = replay(create, data);
    return () => {
      stream.rewind(prefix);
      for (const solve of replacement) stream.push(solve);
      return stream.snapshot();
    };
  }, computeRecordHistory(prefix.concat(replacement)));
}

// Every complete average sets a PB. Stress the cost of reading every bit.
const improving = data.slice(0, 1000).map((s, i) => ({ ...s, millis: 6000 - i, penalty: null }));
compare("Improving 1000", 101, create => () => replay(create, improving).snapshot(), computeRecordHistory(improving));

// Untimed instrumentation. Count actual module instances and exported
// memory for this stream only. Restore the constructor even on failure.
function footprint(create: Factory) {
  const expected = computeRecordHistory(data);
  const original = WebAssembly.Instance;
  const memories = new Set<WebAssembly.Memory>();
  let instances = 0;
  const calls: Record<string, number> = {};
  try {
    WebAssembly.Instance = new Proxy(original, {
      construct(target, args) {
        const instance = Reflect.construct(target, args) as WebAssembly.Instance;
        const memory = instance.exports.memory;
        ok(memory instanceof WebAssembly.Memory);
        memories.add(memory);
        // Only this untimed instrumented instance sees wrapped exports.
        const wrapped = { ...instance.exports };
        for (const [name, fn] of Object.entries(wrapped)) {
          if (typeof fn !== "function") continue;
          wrapped[name] = (...args: number[]) => {
            calls[name] = (calls[name] ?? 0) + 1;
            return fn(...args);
          };
        }
        Object.defineProperty(instance, "exports", { value: wrapped });
        instances++;
        return instance;
      },
    });
    const snapshot = replay(create, data).snapshot();
    deepStrictEqual(snapshot, expected);
    const records = snapshot.history.length;
    const bytes = [...memories].reduce((total, m) => total + m.buffer.byteLength, 0);
    return { instances, bytes, records, calls };
  } finally {
    WebAssembly.Instance = original;
  }
}
const [before, after] = factories.map(footprint);
const averageRecords = computeRecordHistory(data).history.filter(mark => mark.recordType !== "single");
deepStrictEqual(before.calls, { reset: 4, push: data.length * 4 });
deepStrictEqual(after.calls, { resetRecords: 1, pushRecords: data.length, recordBest: averageRecords.length });
deepStrictEqual([before.instances, after.instances], [4, 1]);
deepStrictEqual([before.bytes, after.bytes], [4 * 65536, 65536]);
deepStrictEqual(after.records, before.records);
process.stdout.write(JSON.stringify({ before, after }) + "\n");
