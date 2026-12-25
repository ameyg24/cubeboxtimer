import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createWorkerCore } from "../analyticsWorkerCore";
import { computeDailyStats } from "../dashboardStats";
import { PROTOCOL_VERSION, WORKER_NODES } from "../protocol";
import type { WorkerNode } from "../protocol";
import { createAnalyticsContext, computeSessionStats } from "../../analytics";
import { bestAverageOfN, worstAverageOfN } from "../../analytics/averages";
import { history } from "../../../scripts/rollingData";
import { computeRecordHistory, toChronological } from "../../analytics/records";
import { buildSampleData, SAMPLE_EVENT } from "../../../scripts/benchmarkData";

const NOW = Date.UTC(2026, 4, 1);
const CONTEXT_NODES = WORKER_NODES.filter(
  (n) => n !== "allTimeStats" && n !== "dailyStats"
) as WorkerNode[];

function initMessage(solvesByEvent: Record<string, unknown[]>, competitions: unknown[], version = 1) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: "initialize",
    datasetVersion: version,
    solvesByEvent,
    competitions,
  };
}

function computeMessage(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: "compute",
    requestId: 1,
    datasetVersion: 1,
    event: SAMPLE_EVENT,
    now: NOW,
    nodes: [...WORKER_NODES],
    ...overrides,
  };
}

// The reference implementation: the exact synchronous path the app used
// before the worker existed.
function syncReference(solves: unknown[], competitions: unknown[], event: string, now: number) {
  const ctx = createAnalyticsContext({
    event,
    allSolvesForEvent: solves as never,
    competitionResults: competitions as never,
    now,
  });
  const results: Record<string, unknown> = {};
  for (const node of CONTEXT_NODES) {
    results[node] = (ctx as never as Record<string, () => unknown>)[node]();
  }
  results.allTimeStats = computeSessionStats(solves as never);
  results.dailyStats = computeDailyStats(solves as never, now);
  return results;
}

function expectWorkerEqualsSync(
  solvesByEvent: Record<string, unknown[]>,
  competitions: unknown[],
  event: string
) {
  const core = createWorkerCore();
  core.handle(initMessage(solvesByEvent, competitions));
  const response = core.handle(computeMessage({ event }));
  expect(response.type).toBe("result");
  if (response.type !== "result") return;
  const reference = syncReference(solvesByEvent[event] || [], competitions, event, NOW);
  for (const node of WORKER_NODES) {
    expect(response.results[node], node).toEqual(reference[node]);
  }
  // Everything that crosses the boundary must survive structured clone.
  expect(structuredClone(response)).toEqual(response);
}

describe("worker core equals the synchronous reference implementation", () => {
  it("on empty data", () => {
    expectWorkerEqualsSync({ "3x3x3": [] }, [], "3x3x3");
  });

  it("on the realistic sample dataset", { timeout: 30000 }, () => {
    const { solves, competitionResults } = buildSampleData();
    expectWorkerEqualsSync({ [SAMPLE_EVENT]: solves as never }, competitionResults as never, SAMPLE_EVENT);
  });

  it("on DNF and penalty data", () => {
    const solves = [
      { id: "a", millis: 10000, penalty: null, cubeDimension: "3x3x3", localCreatedAt: 1000 },
      { id: "b", millis: 0, penalty: "DNF", cubeDimension: "3x3x3", localCreatedAt: 2000 },
      { id: "c", millis: 9000, penalty: "+2", cubeDimension: "3x3x3", localCreatedAt: 3000 },
    ];
    expectWorkerEqualsSync({ "3x3x3": solves }, [], "3x3x3");
  });

  it("on import-shaped data (WCA competition rounds + csTimer solves)", () => {
    const solves = [
      { id: "i1", millis: 11000, penalty: null, reviewed: true, cubeDimension: "3x3x3", localCreatedAt: 1000, scramble: "R U R' U'" },
    ];
    const competitions = [
      {
        id: "c1", competitionName: "Nationals 2026", date: "2026-03-01T00:00:00.000Z", event: "3x3x3",
        bestMs: 9500, averageMs: 11200, source: "wca-import",
        wcaCompetitionId: "Nationals2026", wcaRoundId: 1, roundLabel: "First round", wcaId: "2019GABA01",
      },
    ];
    expectWorkerEqualsSync({ "3x3x3": solves }, competitions, "3x3x3");
  });

  it("scopes per event: a 2x2x2 request never sees 3x3x3 solves", () => {
    const { solves, competitionResults } = buildSampleData();
    const twoByTwo = [{ id: "t1", millis: 3000, penalty: null, cubeDimension: "2x2x2", localCreatedAt: 1000 }];
    const solvesByEvent = { [SAMPLE_EVENT]: solves as never[], "2x2x2": twoByTwo };
    const core = createWorkerCore();
    core.handle(initMessage(solvesByEvent, competitionResults as never));
    const response = core.handle(computeMessage({ event: "2x2x2", nodes: ["recordHistory", "allTimeStats"] }));
    expect(response.type).toBe("result");
    if (response.type !== "result") return;
    const reference = syncReference(twoByTwo, competitionResults as never, "2x2x2", NOW);
    expect(response.results.recordHistory).toEqual(reference.recordHistory);
    expect(response.results.allTimeStats).toEqual(reference.allTimeStats);
  });

  it("is deterministic for an explicit now: identical requests produce identical results", { timeout: 30000 }, () => {
    const { solves, competitionResults } = buildSampleData();
    const core = createWorkerCore();
    core.handle(initMessage({ [SAMPLE_EVENT]: solves as never }, competitionResults as never));
    const first = core.handle(computeMessage({ requestId: 1 }));
    const second = core.handle(computeMessage({ requestId: 2 }));
    if (first.type !== "result" || second.type !== "result") throw new Error("expected results");
    expect(second.results).toEqual(first.results);
  });
});

describe("worker core lifecycle", () => {
  it("compute before initialize returns a protocol error, not a crash", () => {
    const core = createWorkerCore();
    const response = core.handle(computeMessage());
    expect(response.type).toBe("error");
    if (response.type === "error") {
      expect(response.error.message).toMatch(/before initialize/);
      expect(response.requestId).toBe(1);
    }
  });

  it("a newer initialize replaces the previous dataset entirely", () => {
    const core = createWorkerCore();
    const solveA = [{ id: "a", millis: 10000, penalty: null, cubeDimension: "3x3x3", localCreatedAt: 1000 }];
    const solveB = [{ id: "b", millis: 8000, penalty: null, cubeDimension: "3x3x3", localCreatedAt: 2000 }];
    core.handle(initMessage({ "3x3x3": solveA }, [], 1));
    core.handle(initMessage({ "3x3x3": solveB }, [], 2));
    const response = core.handle(computeMessage({ datasetVersion: 2, nodes: ["recordHistory"] }));
    if (response.type !== "result") throw new Error("expected result");
    expect(response.datasetVersion).toBe(2);
    const history = response.results.recordHistory as { history: { solveId: string }[] };
    expect(history.history.every((e) => e.solveId === "b")).toBe(true);
  });

  it("responds to malformed messages with a requestId of -1", () => {
    const core = createWorkerCore();
    const response = core.handle({ garbage: true });
    expect(response.type).toBe("error");
    if (response.type === "error") expect(response.requestId).toBe(-1);
  });

  it("tags results with the dataset version they were computed from", () => {
    const core = createWorkerCore();
    core.handle(initMessage({ "3x3x3": [] }, [], 7));
    const response = core.handle(computeMessage({ nodes: ["recordHistory"], event: "3x3x3" }));
    expect(response.datasetVersion).toBe(7);
  });
});

describe("worker module purity", () => {
  it("no module under src/worker imports storage, Firebase, the logger, or reads the clock", () => {
    const dir = join(__dirname, "..");
    const sources = readdirSync(dir)
      // analyticsClient.ts is main-thread code (it owns logging and the
      // Worker lifecycle); the purity constraint applies to everything
      // that runs inside the worker.
      .filter((f) => f.endsWith(".ts") && f !== "analyticsClient.ts")
      .map((f) => ({ file: f, text: readFileSync(join(dir, f), "utf8") }));
    expect(sources.length).toBeGreaterThan(2);
    for (const { file, text } of sources) {
      const imports = text
        .split("\n")
        .filter((line) => /^\s*import\b|\brequire\(/.test(line))
        .join("\n");
      expect(imports, file).not.toMatch(/logger|firebase|storage\/(indexedDb|migration|repository)/i);
      // Code (not comments) must never read the clock or touch globals.
      const code = text.replace(/\/\/[^\n]*/g, "");
      expect(code, file).not.toMatch(/Date\.now\(\)/);
      expect(code, file).not.toMatch(/\bindexedDB\b|\blocalStorage\b|\bdocument\.|\bwindow\./);
    }
  });
});

describe("incremental record requests", () => {
  it("handles event switches, skipped versions, repeated nodes and removed sessions", () => {
    const core = createWorkerCore();
    const a = history(300).map((s, i) => ({ ...s, id: String(i), localCreatedAt: i }));
    const b = a.map(s => ({ ...s, millis: s.millis + 2000 }));
    const request = (event: string, datasetVersion: number, rows: typeof a) => {
      const reply = core.handle(computeMessage({
        event, datasetVersion, nodes: ["recordHistory", "referencePoints", "recordHistory"],
      }));
      if (reply.type === "error") throw new Error(reply.error.message);
      expect(reply.datasetVersion).toBe(datasetVersion);
      expect(reply.results.referencePoints).toEqual([]);
      expect(reply.results.recordHistory).toEqual(computeRecordHistory(toChronological(rows)));
    };
    core.handle(initMessage({ a, b }, [], 1));
    request("a", 1, a);
    request("b", 1, b);
    core.handle(initMessage({ a }, [], 2));
    core.handle(initMessage({ a: a.slice(10) }, [], 3));
    request("a", 3, a.slice(10));
    request("b", 3, []);
  });
});

it("rejects patches without the exact prior dataset", () => {
  const worker = createWorkerCore();
  const patch = { type: "patch", protocolVersion: PROTOCOL_VERSION, baseVersion: 1,
    datasetVersion: 2, changes: [] };
  expect(worker.handle(patch)).toMatchObject({ type: "error", datasetVersion: 0 });
  worker.handle(initMessage({ [SAMPLE_EVENT]: [] }, []));
  expect(worker.handle({ ...patch, baseVersion: 3, datasetVersion: 4 }))
    .toMatchObject({ type: "error", datasetVersion: 1 });
  expect(worker.handle(patch)).toMatchObject({ type: "result", datasetVersion: 2 });
  expect(worker.handle(patch)).toMatchObject({ type: "error", datasetVersion: 2 });
});

it("does not partially publish a valid first range if another event fails", () => {
  const worker = createWorkerCore();
  worker.handle(initMessage({ [SAMPLE_EVENT]: [{ id: "a", millis: 10 }], other: [] }, []));
  const query = computeMessage({ nodes: ["recordHistory"] });
  const original = worker.handle(query);
  for (const [event, start, remove] of [["other", 1, 0], ["other", 0, 1], ["__proto__", 0, 0]]) {
    const response = worker.handle({
      type: "patch", protocolVersion: PROTOCOL_VERSION, baseVersion: 1, datasetVersion: 2,
      changes: [
        { event: SAMPLE_EVENT, start: 0, remove: 1, insert: [] },
        { event, start, remove, insert: [] },
      ],
    });
    expect(response).toMatchObject({ type: "error", requestId: -1, datasetVersion: 1 });
    expect(worker.handle(query)).toEqual(original);
  }
});

it("replays dashboard extrema across appends, penalty edits and deletion below the Wasm threshold", () => {
  const worker = createWorkerCore();
  const rows = history(256).map((solve, i) => ({
    ...solve, id: String(i), localCreatedAt: NOW + i, cubeDimension: SAMPLE_EVENT,
  }));
  let version = 1;
  worker.handle(initMessage({ [SAMPLE_EVENT]: rows.slice() }, [], version));
  function check() {
    const reply = worker.handle(computeMessage({
      datasetVersion: version, nodes: ["recordHistory", "allTimeStats", "dailyStats"],
    }));
    if (reply.type === "error") throw new Error(reply.error.message);
    expect(reply.results.allTimeStats).toMatchObject({
      count: rows.length,
      bestAo5: bestAverageOfN(rows, 5),
      worstAo5: worstAverageOfN(rows, 5),
      bestAo12: bestAverageOfN(rows, 12),
    });
    expect(reply.results.recordHistory).toEqual(computeRecordHistory(toChronological(rows)));
    expect(reply.results.dailyStats).toEqual(computeDailyStats(rows, NOW));
  }
  function patch(start: number, remove: number, insert: typeof rows) {
    const ack = worker.handle({
      type: "patch", protocolVersion: PROTOCOL_VERSION,
      baseVersion: version, datasetVersion: version + 1,
      changes: [{ event: SAMPLE_EVENT, start, remove, insert }],
    });
    expect(ack.type).toBe("result");
    rows.splice(start, remove, ...insert);
    version++;
    check();
  }
  check();
  patch(256, 0, rows.slice(0, 12).map((s, i) => ({
    ...s, millis: 1, penalty: null, id: String(256 + i), localCreatedAt: NOW + 256 + i,
  })));
  patch(261, 2, rows.slice(261, 263).map(s => ({ ...s, penalty: "DNF" })));
  patch(255, 13, []);
});

it("keeps all worker nodes in sync without mutating earlier responses or the initializer", () => {
  const core = createWorkerCore();
  const { solves, competitionResults } = buildSampleData();
  const original = structuredClone(solves);
  const rows = solves.slice();
  core.handle(initMessage({ [SAMPLE_EVENT]: solves }, competitionResults));
  let version = 1;
  function edit(start: number, remove: number, insert: typeof rows) {
    const ack = core.handle({
      protocolVersion: PROTOCOL_VERSION, type: "patch", baseVersion: version,
      datasetVersion: version + 1, changes: [{ event: SAMPLE_EVENT, start, remove, insert }],
    });
    expect(ack.type).toBe("result");
    rows.splice(start, remove, ...insert);
    version++;
    const result = core.handle(computeMessage({ datasetVersion: version }));
    if (result.type === "error") throw Error(result.error.message);
    expect(result.results).toEqual(syncReference(rows, competitionResults, SAMPLE_EVENT, NOW));
    return result;
  }
  const first = edit(rows.length, 0, [{ ...rows[0], id: "new", localCreatedAt: NOW }]);
  const saved = structuredClone(first);
  edit(50, 1, [{ ...rows[50], penalty: "DNF" }]);
  edit(0, 3, []);
  edit(rows.length - 1, 1, []);
  expect(solves).toStrictEqual(original);
  expect(first).toStrictEqual(saved);
});
