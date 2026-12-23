import { deepStrictEqual, strictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { computeRecordHistory, toChronological, type TimedSolve } from "../src/analytics/records";
import { createRecordStream } from "../src/analytics/recordStream";
import { CUBE_DIMENSIONS, type PersistedSession, type PersistedSolve } from "../src/storage/types";
import { createWorkerCore } from "../src/worker/analyticsWorkerCore";
import { datasetMessage } from "../src/worker/datasetPatch";
import { PROTOCOL_VERSION, type WorkerDataset } from "../src/worker/protocol";
import { createSessionProjection } from "../src/worker/sessionProjection";
import { history } from "./rollingData";

const event = "3x3x3";
const warmup = 10, rounds = 301;
type Mode = "single" | "split" | "many" | "inactive" | "penalty" | "review" | "undo";
type Row = PersistedSolve & TimedSolve;

// Reproduce both independent flatMaps from useSolveSessions and
// useAnalyticsDataset at 0acb0ca. The worker path is common to both.
function baseline(sessions: PersistedSession[]) {
  const flatten = (key: string) => sessions.flatMap(s =>
    Array.isArray(s.solves?.[key]) ? s.solves[key] : []);
  const dashboard = flatten(event);
  const solvesByEvent: WorkerDataset["solvesByEvent"] = {};
  CUBE_DIMENSIONS.forEach(key => { solvesByEvent[key] = flatten(key); });
  return { dashboard, solvesByEvent };
}

function receiver(prior: boolean) {
  const core = createWorkerCore();
  const project = createSessionProjection();
  const competitions: WorkerDataset["competitions"] = [];
  let before: WorkerDataset | null = null;
  const projection: number[] = [], total: number[] = [];
  function run(sessions: PersistedSession[], step: number) {
    const version = step + 1;
    const start = performance.now();
    const view = prior ? baseline(sessions) : { solvesByEvent: project(sessions) };
    const dashboard = "dashboard" in view ? view.dashboard : view.solvesByEvent[event];
    const projected = performance.now();
    const next = { solvesByEvent: view.solvesByEvent, competitions };
    const update = datasetMessage(before, next, version);
    const ack = core.handle(structuredClone(update));
    const result = structuredClone(core.handle(structuredClone({
      protocolVersion: PROTOCOL_VERSION, type: "compute", requestId: version,
      datasetVersion: version, event, nodes: ["recordHistory"], now: 0,
    })));
    const end = performance.now();
    before = next;
    if (step > warmup) {
      projection.push(projected - start);
      total.push(end - start);
    }
    if (ack.type !== "result" || ack.datasetVersion !== version ||
        result.type !== "result" || result.datasetVersion !== version) throw Error("worker failed");
    strictEqual(update.type, step ? "patch" : "initialize");
    if (update.type === "patch") {
      strictEqual(update.changes.length, 1);
      strictEqual(update.changes[0].event, event);
      strictEqual(Math.max(update.changes[0].remove, update.changes[0].insert.length), 1);
    }
    return { dashboard, update, result };
  }
  return { run, projection, total };
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(q => values[Math.ceil(values.length * q) - 1].toFixed(4)).join("/");
}

function compare(count: number, mode: Mode) {
  const data: Row[] = history(count + warmup + rounds).map((s, i) => ({
    ...s, id: String(i), localCreatedAt: i, cubeDimension: event,
  }));
  const offset = mode === "split" ? count / 2 : mode === "many" ? count - 1000 : 0;
  const fixed: PersistedSession[] = [];
  const width = mode === "many" ? 1000 : offset;
  for (let i = 0; i < offset; i += width) {
    fixed.push({ id: String(i), solves: { [event]: data.slice(i, i + width) } });
  }
  const inactive = mode === "inactive"
    ? data.slice(1000, count).map(s => ({ ...s, cubeDimension: "4x4x4" })) : [];
  const size = count - inactive.length;
  const old = receiver(true), current = receiver(false);
  for (let step = 0; step <= warmup + rounds; step++) {
    const editing = mode === "penalty" || mode === "review";
    const delta = editing ? 0 : mode === "undo" ? -step : step;
    const rows = data.slice(offset, size + delta);
    if (step && mode === "review") {
      rows[0] = { ...rows[0], reviewed: step % 2 === 1 };
    }
    if (step && mode === "penalty") {
      rows[size - 1] = { ...rows[size - 1], penalty: step % 2 ? "DNF" : "+2" };
    }
    const sessions: PersistedSession[] = [
      { id: "active", solves: { [event]: rows, "4x4x4": inactive } },
      ...fixed,
    ];
    const [first, second] = step % 2 ? [old, current] : [current, old];
    const a = first.run(sessions, step);
    const b = second.run(sessions, step);
    deepStrictEqual(a.update, b.update);
    deepStrictEqual(a.result, b.result);
    strictEqual(a.dashboard.length, b.dashboard.length);
    for (let i = 0; i < a.dashboard.length; i++) {
      if (a.dashboard[i] !== b.dashboard[i]) throw Error("different dashboard row");
    }
    if (!step || step === warmup + rounds) {
      deepStrictEqual(a.result.results.recordHistory, computeRecordHistory(toChronological(a.dashboard as Row[])));
    }
  }
  process.stdout.write(`| ${count} ${mode} | ${percentiles(old.projection)} | ${percentiles(current.projection)} | ${percentiles(old.total)} | ${percentiles(current.total)} |\n`);
}

if (!createRecordStream()) throw Error("Projection benchmark requires the Wasm record kernels");
for (const n of [1000, 25000, 100000]) compare(n, "single");
for (const mode of ["split", "many", "inactive", "review", "penalty", "undo"] as const) compare(100000, mode);
