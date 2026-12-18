import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { createWorkerCore } from "../src/worker/analyticsWorkerCore";
import { datasetMessage } from "../src/worker/datasetPatch";
import { PROTOCOL_VERSION, type WorkerDataset } from "../src/worker/protocol";
import { history } from "./rollingData";

const event = "3x3x3";
const warmup = 5;
const rounds = 101;

function receiver() {
  const core = createWorkerCore();
  const delivery: number[] = [];
  const total: number[] = [];
  function run(before: WorkerDataset | null, after: WorkerDataset, version: number) {
    const start = performance.now();
    const message = datasetMessage(before, after, version);
    const ack = core.handle(structuredClone(message));
    const applied = performance.now();
    if (ack.type !== "result" || ack.datasetVersion !== version) throw new Error("update failed");
    const response = structuredClone(core.handle({
      type: "compute", protocolVersion: PROTOCOL_VERSION, requestId: version,
      datasetVersion: version, event, nodes: ["recordHistory"], now: 0,
    }));
    const end = performance.now();
    if (response.type !== "result" || response.datasetVersion !== version) throw new Error("compute failed");
    if (version > warmup + 1) {
      delivery.push(applied - start);
      total.push(end - start);
    }
    return response;
  }
  return { run, delivery, total };
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(q => values[Math.ceil(values.length * q) - 1].toFixed(3)).join("/");
}

function bench(count: number) {
  const rows = history(count + warmup + rounds).map((s, i) => ({
    ...s, id: String(i), cubeDimension: event, localCreatedAt: i,
  }));
  const competitions: WorkerDataset["competitions"] = [];
  function snapshot(n: number) {
    return { solvesByEvent: { [event]: rows.slice(0, n) }, competitions };
  }
  const full = receiver(), patch = receiver();
  let previous = snapshot(count);
  deepStrictEqual(full.run(null, previous, 1), patch.run(null, previous, 1));
  for (let i = 1; i <= warmup + rounds; i++) {
    const next = snapshot(count + i);
    const a = () => full.run(null, next, i + 1);
    const b = () => patch.run(previous, next, i + 1);
    if (i % 2) deepStrictEqual(a(), b());
    else deepStrictEqual(b(), a());
    previous = next;
  }
  for (const [name, sample] of [["full", full], ["patch", patch]] as const) {
    process.stdout.write(`${count} ${name} p50/p95/p99 ms delivery ${percentiles(sample.delivery)} with records ${percentiles(sample.total)}\n`);
  }
}

for (const n of [1000, 25000, 100000]) bench(n);
