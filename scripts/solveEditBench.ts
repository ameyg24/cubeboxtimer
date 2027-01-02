import { deepStrictEqual, strictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { computeRecordHistory, toChronological, type RecordHistoryResult, type TimedSolve } from "../src/analytics/records";
import { createRecordStream } from "../src/analytics/recordStream";
import * as currentOps from "../src/storage/solveEdits";
import type { PersistedSolve } from "../src/storage/types";
import { createWorkerCore } from "../src/worker/analyticsWorkerCore";
import { datasetMessage } from "../src/worker/datasetPatch";
import { PROTOCOL_VERSION, type WorkerDataset } from "../src/worker/protocol";
import { createSessionProjection } from "../src/worker/sessionProjection";
import { history } from "./rollingData";

const root = process.env.EDIT_BASELINE;
if (!root) throw Error("Run npm run benchmark:solve-edits");
const prior: typeof import("../src/worker/datasetPatch") =
  await import(`${root}/worker/datasetPatch.ts`);
const projection: typeof import("../src/worker/sessionProjection") =
  await import(`${root}/worker/sessionProjection.ts`);

// The archived sender and its session operations must share the same
// module instance. Otherwise the identity checks would miss every edit.
const merged = process.env.EDIT_MERGED === "1";
const priorOps: typeof currentOps | undefined = merged
  ? await import(`${root}/storage/solveEdits.ts`) : undefined;

// Earlier sender-only comparisons deliberately share the current core.
const crossover = process.env.EDIT_CROSSOVER === "1";
const historical = process.env.EDIT_HISTORICAL === "1";
const recent = process.env.EDIT_RECENT === "1";
const ties = process.env.EDIT_TIES === "1";
const corrections = process.env.EDIT_CORRECTIONS === "1";
const oldWorker: typeof import("../src/worker/analyticsWorkerCore") | undefined = corrections
  ? await import(`${root}/worker/analyticsWorkerCore.ts`) : undefined;

const event = "3x3x3";
const warmup = 10, rounds = 301;
type Mode = "append" | "penalty" | "undo" | "split" | "batch";
type Rows = PersistedSolve[];

// Reproduce the immutable operations in useSolveSessions at 65b37c2.
function edit(old: boolean, mode: Mode, rows: Rows, solve: PersistedSolve, step: number, distance = 0) {
  const { appendSolve, patchSolve, removeSolve } = old && priorOps ? priorOps : currentOps;
  const legacy = old && !priorOps;
  const target = rows.length - 1 - distance;
  switch (mode) {
    case "batch":
      return legacy ? [...[...rows, solve], solve] : appendSolve(appendSolve(rows, solve), solve);
    case "split":
    case "append": return legacy ? [...rows, solve] : appendSolve(rows, solve);
    case "undo": return legacy ? rows.filter((_, i) => i !== target) : removeSolve(rows, target);
    case "penalty": {
      const patch = { penalty: step % 2 ? "DNF" : "+2" };
      return legacy ? rows.map((s, i) => i === target ? { ...s, ...patch } : s) : patchSolve(rows, target, patch);
    }
  }
}

function receiver(old: boolean, initial: Rows, fixed: Rows[], position: number, distance = 0) {
  const project = old ? projection.createSessionProjection() : createSessionProjection();
  const message = old ? prior.datasetMessage : datasetMessage;
  const core = old && oldWorker ? oldWorker.createWorkerCore() : createWorkerCore();
  const competitions: WorkerDataset["competitions"] = [];
  let before: WorkerDataset | null = null;
  let rows = initial;
  const inactive = fixed.map((part, i) => ({ id: String(i), solves: { [event]: part } }));
  const offset = fixed.slice(0, position).reduce((n, part) => n + part.length, 0);
  const prefix = inactive.slice(0, position), suffix = inactive.slice(position);
  const sender: number[] = [], query: number[] = [], total: number[] = [];

  function run(mode: Mode, solve: PersistedSolve, step: number) {
    const version = step + 1;
    const start = performance.now();
    if (step) rows = edit(old, mode, rows, solve, step, distance);
    const groups = project([...prefix, { id: "active", solves: { [event]: rows } }, ...suffix]);
    const next = { solvesByEvent: groups, competitions };
    const update = message(before, next, version);
    const sent = performance.now();
    const ack = core.handle(structuredClone(update));
    const request = structuredClone({
      protocolVersion: PROTOCOL_VERSION, type: "compute", requestId: version,
      datasetVersion: version, event, nodes: ["recordHistory"], now: 0,
    });
    const ready = performance.now();
    const response = core.handle(request);
    const computed = performance.now();
    const result = structuredClone(response);
    const end = performance.now();
    before = next;
    if (step > warmup) {
      sender.push(sent - start);
      query.push(computed - ready);
      total.push(end - start);
    }
    if (ack.type !== "result" || ack.datasetVersion !== version ||
        result.type !== "result" || result.datasetVersion !== version) throw Error("worker failed");
    strictEqual(update.type, step ? "patch" : "initialize");
    if (update.type === "patch") {
      strictEqual(update.changes.length, 1);
      const { start, remove, insert } = update.changes[0];
      const appended = mode === "batch" ? 2 : mode === "undo" ? 0 : 1;
      strictEqual(start, offset + rows.length - appended - distance);
      strictEqual(remove, mode === "penalty" || mode === "undo" ? 1 : 0);
      strictEqual(insert.length, appended);
    }
    return { update, result, rows: groups[event] };
  }
  return { run, sender, query, total };
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(q => (1000 * values[Math.ceil(values.length * q) - 1]).toFixed(2)).join("/");
}

function compare(count: number, mode: Mode, sessions = mode === "split" ? 2 : 1, position = 0, group = 1, separated = false, distance = 0, forceRecord = false) {
  if (distance && mode !== "penalty" && mode !== "undo") throw Error("Expected a correction");
  const data = history(count + warmup + rounds).map((s, i) => ({
    ...s, id: String(i), cubeDimension: event, localCreatedAt: Math.floor(i / group),
  }));
  if (forceRecord) {
    // Alternate between a disqualification and a new best even with +2.
    const target = data[count - distance - 1];
    target.millis = 1;
    target.penalty = null;
  }
  if (separated) {
    // Keep the edited row in place and move its equal-time predecessor.
    const earlier = count - distance - 2, other = count / 2;
    strictEqual(data[earlier].localCreatedAt, data[earlier + 1].localCreatedAt);
    if (data[other].localCreatedAt === data[earlier].localCreatedAt) throw Error("Expected a gap");
    [data[earlier], data[other]] = [data[other], data[earlier]];
  }
  const width = count / sessions;
  const fixed = Array.from({ length: sessions - 1 }, (_, i) => data.slice(i * width, (i + 1) * width));
  const initial = data.slice(count - width, count);
  const old = receiver(true, initial, fixed, position, distance);
  const current = receiver(false, initial, fixed, position, distance);
  for (let step = 0; step <= warmup + rounds; step++) {
    const solve = data[count + step - 1];
    const [first, second] = step % 2 ? [old, current] : [current, old];
    const a = first.run(mode, solve, step);
    const b = second.run(mode, solve, step);
    deepStrictEqual(a.update, b.update);
    deepStrictEqual(a.result, b.result);
    if (forceRecord && step) {
      const records = a.result.results.recordHistory as RecordHistoryResult;
      const best = records.currentRecords.single;
      strictEqual(best?.solveId === String(count - distance - 1), step % 2 === 0);
    }
    if (!step || step === warmup + rounds) {
      deepStrictEqual(a.rows, b.rows);
      deepStrictEqual(a.result.results.recordHistory, computeRecordHistory(toChronological(a.rows as TimedSolve[])));
    }
  }
  const phase = corrections ? "query" : "sender";
  const values = [old[phase], current[phase], old.total, current.total].map(percentiles);
  const layout = merged ? ` / ${position + 1} of ${sessions}` : "";
  const detail = ties ? ` group ${group}` : group > 1 ? " tied" : "";
  const age = recent ? ` ${distance} back` : "";
  const label = `${count}${layout} ${mode}${detail}${age}${forceRecord ? " PB" : ""}${separated ? " separated" : ""}`;
  process.stdout.write(`| ${label} | ${values.join(" | ")} |\n`);
}

// Run one sender per process for whole-process hardware counters. Check
// the position and identity of every appended row without timing the core.
function profile(old: boolean) {
  const count = 100000, steps = 2000;
  const data = history(count + steps).map((s, i) => ({
    ...s, id: String(i), cubeDimension: event, localCreatedAt: i,
  }));
  const project = old ? projection.createSessionProjection() : createSessionProjection();
  const message = old ? prior.datasetMessage : datasetMessage;
  const competitions: WorkerDataset["competitions"] = [];
  const offset = merged ? count / 2 : 0;
  const inactive = { id: "fixed", solves: { [event]: data.slice(0, offset) } };
  let rows: Rows = data.slice(offset, count);
  const snapshot = () => ({
    solvesByEvent: project([{ id: "active", solves: { [event]: rows } }, inactive]), competitions,
  });
  let before = snapshot();
  for (let i = 0; i < steps; i++) {
    const solve = data[count + i];
    rows = edit(old, "append", rows, solve, i + 1);
    const after = snapshot();
    const update = message(before, after, i + 2);
    if (update.type !== "patch") throw Error("missing patch");
    deepStrictEqual(update.changes, [{ event, start: count - offset + i, remove: 0, insert: [solve] }]);
    strictEqual(update.changes[0].insert[0], solve);
    before = after;
  }
  deepStrictEqual(rows, data.slice(offset));
  deepStrictEqual(before.solvesByEvent[event], rows.concat(data.slice(0, offset)));
  process.stdout.write(steps + " appends verified\n");
}

// Include startup, both session arrays, message handling and the record
// query in each process. Replay at the phase boundaries checks the trace.
function profileCorrections(old: boolean) {
  const data = history(100000).map((s, i) => ({
    ...s, id: String(i), cubeDimension: event, localCreatedAt: ties ? Math.floor(i / 2) : i,
  }));
  const distance = crossover ? 1023 : historical ? 4096 : recent ? 10 : 0;
  const worker = receiver(old, data.slice(50000), [data.slice(0, 50000)], 0, distance);
  for (let step = 0; step <= 1000; step++) {
    const mode = step <= 500 ? "penalty" : "undo";
    const { rows, result } = worker.run(mode, data[0], step);
    if (step % 500 === 0) {
      deepStrictEqual(result.results.recordHistory, computeRecordHistory(toChronological(rows as TimedSolve[])));
    }
  }
  process.stdout.write("500 corrections and 500 undos verified\n");
}

if (process.env.EDIT_PROFILE) {
  const old = process.env.EDIT_PROFILE === "prior";
  if (corrections) profileCorrections(old);
  else profile(old);
} else {
  if (!createRecordStream()) throw Error("Solve edit benchmark requires the Wasm record kernels");
  if (crossover) {
    for (const count of [5000, 25000, 100000]) compare(count, "penalty", 2, 0, 1, false, 1023);
    compare(100000, "undo", 2, 0, 1, false, 1023);
    for (const distance of [10, 128, 159, 160, 192, 256, 512, 1024]) {
      compare(100000, "penalty", 2, 0, 1, false, distance);
    }
    compare(100000, "undo", 2, 0, 1, false, 160);
    compare(100000, "penalty", 2, 0, 1, false, 512, true);
    compare(100000, "penalty", 2, 0, 2, false, 512);
    compare(100000, "penalty", 1, 0, 1, false, 160);
    compare(100000, "penalty", 1, 0, 1, false, 1023);
    compare(100000, "append", 2);
  } else if (historical) {
    for (const count of [10000, 25000, 100000]) compare(count, "penalty", 2, 0, 1, false, 4096);
    compare(100000, "undo", 2, 0, 1, false, 4096);
    for (const distance of [10, 1023, 1024, 16384, 32768]) compare(100000, "penalty", 2, 0, 1, false, distance);
    compare(100000, "penalty", 2, 0, 1, false, 4096, true);
    compare(100000, "penalty", 2, 0, 2, false, 4096);
    compare(100000, "penalty", 2, 0, 2, true, 4096);
    compare(100000, "penalty", 1, 0, 1, false, 4096);
  } else if (recent && ties) {
    for (const count of [2000, 25000, 100000]) compare(count, "penalty", 2, 0, 2, false, 10);
    compare(100000, "undo", 2, 0, 2, false, 10);
    for (const distance of [0, 11, 1023, 1024]) compare(100000, "penalty", 2, 0, 2, false, distance);
    for (const group of [1, 8, 100]) compare(100000, "penalty", 2, 0, group, false, 110);
    compare(100000, "penalty", 2, 0, 2, true, 10);
    compare(100000, "penalty", 1, 0, 2, false, 10);
  } else if (recent) {
    for (const count of [2000, 25000, 100000]) compare(count, "penalty", 2, 0, 1, false, 10);
    for (const distance of [0, 1, 100, 1023, 1024]) compare(100000, "penalty", 2, 0, 1, false, distance);
    compare(100000, "undo", 2, 0, 1, false, 10);
    for (const sessions of [1, 2]) compare(100000, "penalty", sessions, 0, 2, false, 10);
    compare(100000, "penalty", 1, 0, 1, false, 10);
  } else if (ties) {
    for (const count of [2000, 25000, 100000]) compare(count, "penalty", 2, 0, 2);
    for (const group of [1, 8, 100, 2000]) compare(100000, "penalty", 2, 0, group);
    compare(100000, "undo", 2, 0, 2);
    compare(100000, "append", 2, 0, 8);
    compare(100000, "penalty", 1, 0, 2);
    compare(100000, "penalty", 2, 0, 2, true);
  } else if (corrections) {
    for (const mode of ["penalty", "undo"] as const) {
      for (const count of [2000, 25000, 100000]) compare(count, mode, 2);
    }
    compare(100000, "append", 2);
    compare(100000, "penalty", 1);
    compare(100000, "undo", 1);
    compare(100000, "penalty", 2, 0, 2);
  } else if (merged) {
    for (const count of [1000, 25000, 100000]) compare(count, "append", 2);
    for (const sessions of [1, 10, 100]) compare(100000, "append", sessions);
    compare(100000, "append", 2, 1);
    compare(100000, "append", 10, 5);
    for (const mode of ["penalty", "undo", "batch"] as const) compare(100000, mode, 2);
  } else {
    for (const count of [1000, 25000, 100000]) compare(count, "append");
    compare(100000, "penalty");
    compare(100000, "undo");
    compare(100000, "split");
    compare(100000, "batch");
  }
}
