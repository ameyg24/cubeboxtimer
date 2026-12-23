// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { createSessionProjection } from "../sessionProjection";
import { createAnalyticsClient } from "../analyticsClient";
import { createWorkerCore } from "../analyticsWorkerCore";
import type { ClientMessage, WorkerMessage } from "../protocol";

const solvesByEvent = (ids: string[]) => ({
  "3x3x3": ids.map((id, i) => ({
    id,
    millis: 10000 + i,
    penalty: null,
    cubeDimension: "3x3x3",
    localCreatedAt: 1000 + i,
  })),
});

// A fake worker wrapping the real core, with controllable failure. Uses
// the same asynchronous + structured-clone message discipline as a real
// Worker, so these tests exercise the true protocol path.
function createFakeWorkerFactory({ failOnCreate = 0, crashOnCompute = 0 } = {}) {
  const sent: ClientMessage[] = [];
  let creations = 0;
  const factory = () => {
    creations += 1;
    if (creations <= failOnCreate) throw new Error("construction failed");
    const core = createWorkerCore();
    const instance = creations;
    const workerLike = {
      onmessage: null as ((e: { data: WorkerMessage }) => void) | null,
      onerror: null as ((e: unknown) => void) | null,
      onmessageerror: null as ((e: unknown) => void) | null,
      terminated: false,
      terminate() {
        this.terminated = true;
      },
      postMessage(message: ClientMessage) {
        const request = structuredClone(message);
        sent.push(request);
        queueMicrotask(() => {
          if (workerLike.terminated) return;
          if (request.type === "compute" && instance <= crashOnCompute) {
            workerLike.onerror?.(new Error("simulated worker crash"));
            return;
          }
          const response = structuredClone(core.handle(request));
          workerLike.onmessage?.({ data: response });
        });
      },
    };
    return workerLike;
  };
  return { factory, sent, createdCount: () => creations };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("analyticsClient lifecycle", () => {
  it("initialization followed by compute returns version-tagged results", async () => {
    const { factory } = createFakeWorkerFactory();
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    const outcome = await client.compute(["recordHistory"], "3x3x3", 5000);
    expect(outcome.datasetVersion).toBe(1);
    const history = outcome.results.recordHistory as { history: { solveId: string }[] };
    expect(history.history.some((e) => e.solveId === "a")).toBe(true);
  });

  it("rejects compute before any dataset is set", async () => {
    const { factory } = createFakeWorkerFactory();
    const client = createAnalyticsClient({ createWorker: factory });
    await expect(client.compute(["recordHistory"], "3x3x3", 1)).rejects.toThrow(/before any dataset/);
  });

  it("a newer dataset supersedes an older one: results reflect the latest state", async () => {
    const { factory } = createFakeWorkerFactory();
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    client.setDataset({ solvesByEvent: solvesByEvent(["b"]), competitions: [] });
    const outcome = await client.compute(["recordHistory"], "3x3x3", 5000);
    expect(outcome.datasetVersion).toBe(2);
    const history = outcome.results.recordHistory as { history: { solveId: string }[] };
    expect(history.history.every((e) => e.solveId === "b")).toBe(true);
  });

  it("a compute issued before a dataset replacement resolves tagged with its older version", async () => {
    const { factory } = createFakeWorkerFactory();
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    const inFlight = client.compute(["recordHistory"], "3x3x3", 5000);
    client.setDataset({ solvesByEvent: solvesByEvent(["b"]), competitions: [] });
    const outcome = await inFlight;
    // The consumer compares this against getDatasetVersion() and discards.
    expect(outcome.datasetVersion).toBe(1);
    expect(client.getDatasetVersion()).toBe(2);
  });

  it("notifies subscribers on every dataset change", () => {
    const { factory } = createFakeWorkerFactory();
    const client = createAnalyticsClient({ createWorker: factory });
    const listener = vi.fn();
    const unsubscribe = client.subscribe(listener);
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    client.setDataset({ solvesByEvent: solvesByEvent(["b"]), competitions: [] });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    client.setDataset({ solvesByEvent: solvesByEvent(["c"]), competitions: [] });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("recovers from a worker crash exactly once and keeps serving results", async () => {
    const { factory, createdCount } = createFakeWorkerFactory({ crashOnCompute: 1 });
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });

    // First compute crashes worker #1; the pending promise rejects.
    await expect(client.compute(["recordHistory"], "3x3x3", 1)).rejects.toThrow(/worker failed/);
    await flush();
    expect(client.getMode()).toBe("worker");
    expect(createdCount()).toBe(2); // replaced once, re-initialized

    const outcome = await client.compute(["recordHistory"], "3x3x3", 1);
    expect(outcome.datasetVersion).toBe(1);
  });

  it("falls back to the in-process core after repeated failures, with no retry loop", async () => {
    const { factory, createdCount } = createFakeWorkerFactory({ crashOnCompute: 2 });
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });

    await expect(client.compute(["recordHistory"], "3x3x3", 1)).rejects.toThrow();
    await flush();
    await expect(client.compute(["recordHistory"], "3x3x3", 1)).rejects.toThrow();
    await flush();

    expect(client.getMode()).toBe("inline");
    expect(createdCount()).toBe(2); // never a third real worker

    // The fallback still produces correct, version-tagged results.
    const outcome = await client.compute(["recordHistory"], "3x3x3", 1);
    const history = outcome.results.recordHistory as { history: { solveId: string }[] };
    expect(history.history.some((e) => e.solveId === "a")).toBe(true);
    expect(createdCount()).toBe(2);
  });

  it("uses the in-process fallback when Worker construction throws", async () => {
    const { factory } = createFakeWorkerFactory({ failOnCreate: 99 });
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    const outcome = await client.compute(["allTimeStats"], "3x3x3", 1);
    expect(client.getMode()).toBe("inline");
    expect((outcome.results.allTimeStats as { count: number }).count).toBe(1);
  });

  it("uses the in-process fallback when no Worker global exists (jsdom default)", async () => {
    const client = createAnalyticsClient();
    expect(client.getMode()).toBe("inline");
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    const outcome = await client.compute(["recordHistory"], "3x3x3", 1);
    expect(outcome.datasetVersion).toBe(1);
  });

  it("an analytics error inside the worker rejects only that request", async () => {
    const { factory } = createFakeWorkerFactory();
    const client = createAnalyticsClient({ createWorker: factory });
    client.setDataset({ solvesByEvent: solvesByEvent(["a"]), competitions: [] });
    // Force an error via a malformed-at-runtime request (unknown node is
    // rejected by validation inside the worker).
    await expect(
      client.compute(["notANode" as never], "3x3x3", 1)
    ).rejects.toThrow(/known nodes/);
    // The client is still healthy afterward.
    const outcome = await client.compute(["recordHistory"], "3x3x3", 1);
    expect(outcome.datasetVersion).toBe(1);
  });
});

const immutable = { immutable: true };
const dataset = (ids: string[]) => ({ solvesByEvent: solvesByEvent(ids), competitions: [] });

it("requires consecutive immutable snapshots to enable compact messages", async () => {
  const { factory, sent } = createFakeWorkerFactory();
  const client = createAnalyticsClient({ createWorker: factory });
  const first = dataset(["a"]);
  const second = { ...first, solvesByEvent: { "3x3x3": [
    ...first.solvesByEvent["3x3x3"], ...solvesByEvent(["b"])["3x3x3"],
  ] } };
  client.setDataset(first);
  client.setDataset(first, immutable);
  client.setDataset(second, immutable);
  client.setDataset(first);
  expect(sent.map(m => m.type)).toEqual(["initialize", "initialize", "patch", "initialize"]);
  expect(sent[2]).toMatchObject({ changes: [{ start: 1, remove: 0, insert: [{ id: "b" }] }] });
  expect(sent[2]).not.toHaveProperty("solvesByEvent");
  await flush();
});

it("observes in-place modifications from non-React producers", async () => {
  const client = createAnalyticsClient();
  const input = dataset(["a"]);
  client.setDataset(input);
  input.solvesByEvent["3x3x3"][0].millis = 1234;
  client.setDataset(input);
  const outcome = await client.compute(["recordHistory"], "3x3x3", 1);
  expect(outcome.results.recordHistory).toMatchObject({ currentRecords: { single: { valueMs: 1234 } } });
});

it("resolves queued queries against their matching dataset versions", async () => {
  const { factory } = createFakeWorkerFactory();
  const client = createAnalyticsClient({ createWorker: factory });
  const pending = [];
  for (let n = 1; n <= 8; n++) {
    client.setDataset(dataset(Array.from({ length: n }, (_, i) => String(i))), immutable);
    pending.push(client.compute(["allTimeStats"], "3x3x3", 1));
  }
  const outcomes = await Promise.all(pending);
  outcomes.forEach((outcome, i) => {
    expect(outcome).toMatchObject({ datasetVersion: i + 1, results: { allTimeStats: { count: i + 1 } } });
  });
});

it("resynchronizes a silently dropped patch and retries the outstanding query once", async () => {
  const { factory, sent } = createFakeWorkerFactory();
  const worker = factory();
  const post = worker.postMessage;
  worker.postMessage = message => {
    if (message.type !== "patch") post(message);
  };
  const client = createAnalyticsClient({ createWorker: () => worker });
  client.setDataset(dataset(["a"]), immutable);
  client.setDataset(dataset(["b"]), immutable);
  const result = await client.compute(["recordHistory"], "3x3x3", 1);
  expect(result).toMatchObject({
    datasetVersion: 2, results: { recordHistory: { currentRecords: { single: { solveId: "b" } } } },
  });
  expect(sent.map(m => m.type)).toEqual(["initialize", "compute", "initialize", "compute"]);
  client.setDataset(dataset(["c"]), immutable);
  expect(sent[sent.length - 1].type).toBe("initialize");
});

it("resends one current snapshot for a rejected chain, ignoring stale query IDs", async () => {
  const { factory, sent } = createFakeWorkerFactory();
  const worker = factory();
  const post = worker.postMessage;
  worker.postMessage = m => post(m.type === "patch" ? { ...m, baseVersion: 99 } : m);
  const client = createAnalyticsClient({ createWorker: () => worker });
  client.setDataset(dataset(["a"]), immutable);
  client.setDataset(dataset(["b"]), immutable);
  client.setDataset(dataset(["c", "d"]), immutable);
  const [stats, records] = await Promise.all([
    client.compute(["allTimeStats"], "3x3x3", 1),
    client.compute(["recordHistory"], "3x3x3", 1),
  ]);
  expect(stats).toMatchObject({ datasetVersion: 3, results: { allTimeStats: { count: 2 } } });
  expect(records.results.recordHistory).toMatchObject({ currentRecords: { single: { solveId: "c" } } });
  expect(sent.filter(m => m.type === "initialize")).toHaveLength(2);
});

it("rejects a persistent version mismatch instead of retrying indefinitely", async () => {
  const { factory, sent } = createFakeWorkerFactory();
  const worker = factory();
  const post = worker.postMessage;
  worker.postMessage = m => {
    if (m.type === "compute" || m.datasetVersion === 1) post(m);
  };
  const client = createAnalyticsClient({ createWorker: () => worker });
  client.setDataset(dataset(["a"]), immutable);
  client.setDataset(dataset(["b"]), immutable);
  await expect(client.compute(["recordHistory"], "3x3x3", 1)).rejects.toThrow(/version mismatch/);
  expect(sent.filter(m => m.type === "compute")).toHaveLength(2);
});

it("restores the latest complete state to a replacement worker", async () => {
  const { factory, sent } = createFakeWorkerFactory({ crashOnCompute: 1 });
  const client = createAnalyticsClient({ createWorker: factory });
  client.setDataset(dataset(["a"]), immutable);
  client.setDataset(dataset(["b", "c"]), immutable);
  await expect(client.compute(["allTimeStats"], "3x3x3", 1)).rejects.toThrow(/worker failed/);
  expect(sent.map(m => m.type)).toEqual(["initialize", "patch", "compute", "initialize"]);
  expect(await client.compute(["allTimeStats"], "3x3x3", 1))
    .toMatchObject({ datasetVersion: 2, results: { allTimeStats: { count: 2 } } });
});

it("ignores error callbacks from a terminated worker", async () => {
  const { factory } = createFakeWorkerFactory();
  const old = factory();
  const replacement = factory();
  const createWorker = vi.fn().mockReturnValueOnce(old).mockReturnValue(replacement);
  const client = createAnalyticsClient({ createWorker });
  client.setDataset(dataset(["a"]), immutable);
  old.onerror?.("crash");
  old.onmessageerror?.("late failure");
  expect(client.getMode()).toBe("worker");
  expect(replacement.terminated).toBe(false);
  expect((await client.compute(["recordHistory"], "3x3x3", 1)).datasetVersion).toBe(1);
});

it("keeps the last published version and rows after a synchronous clone failure", async () => {
  const { factory } = createFakeWorkerFactory();
  const client = createAnalyticsClient({ createWorker: factory });
  client.setDataset(dataset(["a"]), immutable);
  const bad = dataset(["b"]);
  Object.assign(bad.solvesByEvent["3x3x3"][0], { invalid: () => null });
  expect(() => client.setDataset(bad, immutable)).toThrow();
  expect(client.getDatasetVersion()).toBe(1);
  const outcome = await client.compute(["recordHistory"], "3x3x3", 1);
  expect(outcome.results.recordHistory).toMatchObject({ currentRecords: { single: { solveId: "a" } } });
});

it("matches snapshot delivery through rolling history edits, session removal and backfill", async () => {
  const { factory, sent } = createFakeWorkerFactory();
  const fast = createAnalyticsClient({ createWorker: factory });
  const reference = createAnalyticsClient();
  const event = "3x3x3";
  const initial = dataset(Array.from({ length: 600 }, (_, i) => String(i)));
  const rows = initial.solvesByEvent[event];
  const faster = { ...rows[100], millis: 500, id: "new", localCreatedAt: 2000 };
  const edited = [...rows.slice(0, 300), faster, ...rows.slice(300)];
  const withPenalty = edited.map(s => s === faster ? { ...s, penalty: "+2" } : s);
  const remaining = withPenalty.slice(275);
  for (const solves of [rows, edited, withPenalty, remaining, [rows[0], ...remaining]]) {
    const input = { solvesByEvent: { [event]: solves }, competitions: [] };
    fast.setDataset(input, immutable);
    reference.setDataset(input);
    const [actual, expected] = await Promise.all([fast, reference].map(client =>
      client.compute(["recordHistory", "allTimeStats", "dailyStats"], event, 5000)
    ));
    expect(actual).toEqual(expected);
  }
  expect(sent.filter(m => m.type === "patch")).toHaveLength(4);
});

it("restarts from the latest projected rows after an active session was removed", async () => {
  const { factory, sent } = createFakeWorkerFactory({ crashOnCompute: 1 });
  const client = createAnalyticsClient({ createWorker: factory });
  const project = createSessionProjection();
  const a = { id: "a", solves: solvesByEvent(["deleted"]) };
  const b = { id: "b", solves: solvesByEvent(["kept"]) };
  client.setDataset({ solvesByEvent: project([a, b]), competitions: [] }, { immutable: true });
  client.setDataset({ solvesByEvent: project([b]), competitions: [] }, { immutable: true });
  await expect(client.compute(["recordHistory"], "3x3x3", 0)).rejects.toThrow(/worker failed/);
  const outcome = await client.compute(["recordHistory"], "3x3x3", 0);
  expect(sent.map(m => m.type)).toEqual(["initialize", "patch", "compute", "initialize", "compute"]);
  expect(outcome.datasetVersion).toBe(2);
  expect(outcome.results.recordHistory).toMatchObject({ currentRecords: { single: { solveId: "kept" } } });
});
