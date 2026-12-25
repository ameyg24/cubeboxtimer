import { deepStrictEqual, strictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { computeRecordHistory, toChronological } from "../src/analytics/records";
import { createWorkerCore } from "../src/worker/analyticsWorkerCore";
import { createWorkerPatcher, datasetMessage } from "../src/worker/datasetPatch";
import { PROTOCOL_VERSION, type PatchMessage, type WorkerDataset } from "../src/worker/protocol";
import { history } from "./rollingData";

const root = process.env.RECORD_BASELINE;
if (!root) throw new Error("Run npm run benchmark:record-patches");
const old: typeof import("../src/worker/analyticsWorkerCore") =
  await import(`${root}/worker/analyticsWorkerCore.ts`);
const sender: typeof import("../src/worker/datasetPatch") =
  await import(`${root}/worker/datasetPatch.ts`);

const event = "3x3x3";
const warmup = 5;
const rounds = 501;
const buffers = process.env.RECORD_MODE === "--buffers";

function receiver(make: typeof createWorkerCore, message: typeof datasetMessage) {
  const core = make();
  const total: number[] = [];
  const query: number[] = [];
  const apply: number[] = [];

  function run(before: WorkerDataset | null, next: WorkerDataset, version: number) {
    const start = performance.now();
    const update = message(before, next, version);
    const incoming = structuredClone(update);
    const applying = performance.now();
    const ack = core.handle(incoming);
    const applied = performance.now();
    const request = structuredClone({
      protocolVersion: PROTOCOL_VERSION, type: "compute", requestId: version,
      datasetVersion: version, event, nodes: ["recordHistory"], now: 0,
    });
    const ready = performance.now();
    const response = core.handle(request);
    const computed = performance.now();
    const result = structuredClone(response);
    const end = performance.now();
    if (before && update.type !== "patch") throw new Error("expected patch");
    if (buffers && update.type === "patch") {
      const [change] = update.changes;
      if (update.changes.length !== 1 || change.event !== event ||
          Math.max(change.remove, change.insert.length) !== 1) throw Error("expected one changed row");
    }
    if (ack.type !== "result" || ack.datasetVersion !== version ||
        result.type !== "result" || result.datasetVersion !== version) throw new Error("worker failed");
    if (version > warmup + 1) {
      apply.push(applied - applying);
      total.push(end - start);
      query.push(computed - ready);
    }
    return { result, update };
  }
  return { run, total, query, apply };
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(q => values[Math.ceil(values.length * q) - 1].toFixed(4)).join("/");
}

function compare(count: number, mode: "ordered" | "interleaved" | "review" | "penalty" | "undo") {
  const data = history(count + warmup + rounds).map((s, i) => ({
    ...s, reviewed: false, id: String(i), localCreatedAt: i, cubeDimension: event,
  }));
  const previous = receiver(old.createWorkerCore, sender.datasetMessage);
  const current = receiver(createWorkerCore, datasetMessage);
  const competitions: WorkerDataset["competitions"] = [];
  let before: WorkerDataset | null = null;
  for (let step = 0; step <= warmup + rounds; step++) {
    const delta = mode === "undo" ? -step : mode === "review" || mode === "penalty" ? 0 : step;
    const input = data.slice(0, count + delta);
    if (step && mode === "review") {
      input[0] = { ...input[0], reviewed: step % 2 === 1 };
    }
    if (step && mode === "penalty") {
      input[count - 1] = { ...input[count - 1], penalty: step % 2 ? "DNF" : "+2" };
    }
    // A newer session comes first in flattened order. Each new solve
    // lands in the middle of that array and at the chronological end.
    if (mode === "interleaved") {
      const older = input.splice(0, count / 2);
      for (const row of older) input.push(row);
    }
    const next = { solvesByEvent: { [event]: input }, competitions };
    const first = step % 2 ? previous : current;
    const second = step % 2 ? current : previous;
    const leading = first.run(before, next, step + 1);
    const paired = second.run(before, next, step + 1);
    deepStrictEqual(leading.update, paired.update);
    deepStrictEqual(leading.result, paired.result);
    if (!step || step === warmup + rounds) {
      deepStrictEqual(leading.result.results.recordHistory, computeRecordHistory(toChronological(input)));
    }
    before = next;
  }
  if (buffers) {
    const columns = [previous.apply, current.apply, previous.total, current.total].map(percentiles);
    process.stdout.write(`| ${count} ${mode} | ${columns.join(" | ")} |\n`);
    return;
  }
  for (const [name, sample] of [["old", previous], ["new", current]] as const) {
    process.stdout.write(`${count} ${mode} ${name} ms p50/p95/p99 total ${percentiles(sample.total)} query ${percentiles(sample.query)}\n`);
  }
}

for (const n of [1000, 25000, 100000]) compare(n, "ordered");
compare(100000, "interleaved");
compare(100000, "review");
compare(100000, "penalty");
compare(100000, "undo");


// Count array identities separately from timing. Engine backing-store
// growth, heap bytes and garbage collection are outside this observation.
function countReplacements() {
  const input = history(100000 + rounds).map((solve, i) => ({
    ...solve, id: String(i), localCreatedAt: i, cubeDimension: event,
  }));
  const apply = createWorkerPatcher();
  const initial = input.slice(0, 100000);
  let prior: WorkerDataset = { solvesByEvent: { [event]: initial }, competitions: [] };
  let next = prior;
  let oldCount = 0, newCount = 0;
  for (let i = 0; i < rounds; ++i) {
    const start = 100000 + i;
    const patch: PatchMessage = {
      type: "patch", protocolVersion: PROTOCOL_VERSION, baseVersion: i + 1, datasetVersion: i + 2,
      changes: [{ event, start, remove: 0, insert: [input[start]] }],
    };
    const a = sender.applyPatch(prior, i + 1, patch);
    const b = apply(next, i + 1, patch).dataset;
    if (a.solvesByEvent[event] !== prior.solvesByEvent[event]) ++oldCount;
    if (b.solvesByEvent[event] !== next.solvesByEvent[event]) ++newCount;
    prior = a;
    next = b;
  }
  deepStrictEqual(prior, next);
  strictEqual(initial.length, 100000);
  strictEqual(oldCount, rounds);
  strictEqual(newCount, 1);
  process.stdout.write(`Array replacements over ${rounds} appends: ${oldCount} prior, ${newCount} current.\n`);
}
if (buffers) countReplacements();

// Include the first detach and any early backing-store resize. Reuse the
// same immutable seed array, with new patch ownership on every trial.
function initialWrites() {
  const count = 100000;
  const input = history(count + 3).map((solve, i) => ({
    ...solve, id: String(i), localCreatedAt: i, cubeDimension: event,
  }));
  const seed: WorkerDataset = { solvesByEvent: { [event]: input.slice(0, count) }, competitions: [] };
  const changes: PatchMessage[] = input.slice(count).map((row, i) => ({
    type: "patch", protocolVersion: PROTOCOL_VERSION, baseVersion: i + 1, datasetVersion: i + 2,
    changes: [{ event, start: count + i, remove: 0, insert: [row] }],
  }));
  const timings = changes.map(() => [new Array<number>(), new Array<number>()]);
  for (let trial = 0; trial < rounds + warmup; ++trial) {
    const apply = createWorkerPatcher();
    const outputs = [seed, seed];
    for (const side of trial % 2 ? [1, 0] : [0, 1]) {
      for (const [i, patch] of changes.entries()) {
        const start = performance.now();
        outputs[side] = side ? apply(outputs[side], i + 1, patch).dataset
          : sender.applyPatch(outputs[side], i + 1, patch);
        const elapsed = performance.now() - start;
        if (trial >= warmup) timings[i][side].push(elapsed);
      }
    }
    strictEqual(seed.solvesByEvent[event].length, count);
    deepStrictEqual(outputs[0], outputs[1]);
  }
  for (const [i, samples] of timings.entries()) {
    process.stdout.write(`| Write ${i + 1} | ${samples.map(percentiles).join(" | ")} |\n`);
  }
}
if (buffers) initialWrites();
