import { afterEach, expect, it, vi } from "vitest";
import { history } from "../../../scripts/rollingData";
import { computeRecordHistory, toChronological } from "../../analytics/records";
import type { TimedSolve } from "../../analytics/records";
import type { PersistedSolve } from "../../storage/types";
import * as wasm from "../../analytics/rollingWasm";
import { createWorkerCore } from "../analyticsWorkerCore";
import { MAX_PATCH_ROWS } from "../datasetPatch";
import { PROTOCOL_VERSION, type SolveChange, type WorkerNode } from "../protocol";

type Row = TimedSolve & PersistedSolve;
const rows = (count = 300): Row[] => history(count).map((s, i) => ({
  ...s, id: String(i), localCreatedAt: i, cubeDimension: "A",
}));
function fresh(time: number, millis = 1): Row {
  return { id: "new-" + time, localCreatedAt: time, millis, cubeDimension: "A" };
}
const full = (input: Row[]) => computeRecordHistory(toChronological(input));

afterEach(() => vi.restoreAllMocks());

// Keep an independent mutable oracle. Only the worker gets structured clones.
function scenario(input = rows()) {
  const core = createWorkerCore();
  const protocolVersion = PROTOCOL_VERSION;
  let version = 0;
  function initialize(next: Row[], other: Row[] = []) {
    const ack = core.handle(structuredClone({
      protocolVersion, type: "initialize", datasetVersion: ++version,
      solvesByEvent: { A: next, B: other }, competitions: [],
    }));
    expect(ack).toMatchObject({ type: "result", datasetVersion: version });
    input = next;
  }
  function patch(changes: SolveChange[], baseVersion = version) {
    return core.handle(structuredClone({
      protocolVersion, type: "patch", baseVersion, datasetVersion: baseVersion + 1, changes,
    }));
  }
  function edit(start: number, remove: number, ...insert: Row[]) {
    const ack = patch([{ event: "A", start, remove, insert }]);
    expect(ack).toMatchObject({ type: "result", datasetVersion: version + 1 });
    version++;
    input.splice(start, remove, ...insert);
  }
  function request(event = "A", nodes: WorkerNode[] = ["recordHistory"]) {
    const result = core.handle({
      protocolVersion, type: "compute", requestId: 1, event, nodes, now: 0, datasetVersion: version,
    });
    if (result.type === "error") throw new Error(result.error.message);
    expect(result.datasetVersion).toBe(version);
    return result.results.recordHistory;
  }
  function check() {
    expect(request()).toEqual(full(input));
  }
  initialize(input);
  check();
  return { edit, request, check, initialize, patch };
}

it("checks a single appended duration and never rescans a repeated query", () => {
  const input = rows();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(input.length, 0, fresh(300));
  const first = worker.request();
  expect(worker.request()).toEqual(first);
  expect(checked.mock.calls).toEqual([[1]]);
  expect(first).toEqual(full(input));
});

it("appends to an earlier flattened session even with an older session after it", () => {
  const input = rows();
  input.push(...input.splice(0, 150));
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(150, 0, fresh(300, 3), fresh(300, 2));
  worker.edit(152, 0, fresh(301));
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[3], [2], [1]]);
  expect(result).toEqual(full(input));
});

it("drains each accepted append once across skipped versions", () => {
  const input = rows();
  const worker = scenario(input);
  for (let i = 0; i < 12; i++) {
    worker.edit(input.length, 0, fresh(300 + i, 20 - i));
    if (i % 4 === 0) expect(worker.request("A", ["allTimeStats"])).toBeUndefined();
  }
  expect(worker.request("A", ["recordHistory", "recordHistory"])).toEqual(full(input));
  worker.check();
});

it("preserves queued and committed records through metadata changes", () => {
  const input = rows();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(150, 0, fresh(300));
  for (const i of [149, 150, 151]) worker.edit(i, 1, { ...input[i], reviewed: true });
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[1]]);
  expect(result).toEqual(full(input));
});

it.each([
  { id: "corrected" }, { millis: 15000 }, { penalty: "DNF" as const }, { localCreatedAt: 1 },
])("invalidates a pending record on an edit to %o", patch => {
  const worker = scenario();
  worker.edit(300, 0, fresh(300));
  worker.edit(300, 1, { ...fresh(300), ...patch });
  worker.edit(301, 0, fresh(301, 2));
  worker.check();
});

it("handles deleting both unconsumed and committed records", () => {
  const input = rows();
  input[100] = fresh(100, 3);
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300));
  worker.edit(300, 1);
  worker.check();
  worker.edit(300, 0, fresh(301, 2));
  worker.edit(100, 1);
  worker.check();
});

it("sorts a tied middle insertion ahead of an earlier patch at the same time", () => {
  const worker = scenario();
  worker.edit(300, 0, { ...fresh(400), id: "later-in-array" });
  worker.edit(4, 0, { ...fresh(400), id: "earlier-in-array" });
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "earlier-in-array" } } });
  worker.check();
});

it("discards the queue after a backfill and resumes from the sorted maximum", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(1, 0, fresh(800, 4));
  worker.edit(1, 0, fresh(801, 3), fresh(500, 2));
  worker.check();
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(1, 0, fresh(802));
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[1]]);
  expect(result).toEqual(full(input));
});

it("falls back for fractional imports and can restart after correction", () => {
  const worker = scenario();
  worker.edit(300, 0, fresh(300));
  worker.edit(301, 0, fresh(301, 0.25));
  worker.check();
  worker.edit(301, 1, fresh(301, 4));
  worker.edit(302, 0, fresh(302, 0));
  worker.check();
});

it("never infers chronology from the last row when a timestamp is nonfinite", () => {
  const input = rows();
  input[10].localCreatedAt = NaN;
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(5, 0, fresh(500));
  const result = worker.request();
  expect(checked).toHaveBeenCalledTimes(input.length);
  expect(result).toEqual(full(input));
});

it.each([MAX_PATCH_ROWS, MAX_PATCH_ROWS + 1])("bounds pending work across %i inserts", n => {
  const input = rows();
  const worker = scenario(input);
  const more = Array.from({ length: n }, (_, i) => fresh(300 + i, n - i));
  worker.edit(300, 0, ...more.slice(0, 512));
  worker.edit(812, 0, ...more.slice(512));
  const checked = vi.spyOn(wasm, "canStream");
  const result = worker.request();
  expect(checked).toHaveBeenCalledTimes(n > MAX_PATCH_ROWS ? input.length : 0);
  expect(result).toEqual(full(input));
});

it("does not advance or discard pending work on failed patches", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300));
  const checked = vi.spyOn(wasm, "canStream");
  const valid = { event: "A", start: 301, remove: 0, insert: [fresh(301, 0)] };
  expect(worker.patch([valid], 1)).toMatchObject({ type: "error", datasetVersion: 2 });
  expect(worker.patch([valid, { ...valid, event: "B" }])).toMatchObject({ type: "error", datasetVersion: 2 });
  const result = worker.request();
  expect(checked).not.toHaveBeenCalled();
  expect(result).toEqual(full(input));
});

it("rechecks a same-size snapshot even when the last solve and every ID match", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300));
  worker.initialize(input.map((s, i) => i === 10 ? { ...s, millis: 0, penalty: null } : s));
  worker.check();
});

it("does not leak queued records across event switches or session resets", () => {
  const worker = scenario();
  const b = rows().reverse();
  worker.initialize(rows(), b);
  worker.check();
  worker.edit(300, 0, fresh(300));
  expect(worker.request("B")).toEqual(full(b));
  worker.check();
  worker.edit(301, 0, fresh(301));
  worker.edit(0, 302);
  worker.check();
  worker.edit(0, 0, ...rows(255));
  worker.check();
  worker.edit(255, 0, fresh(255));
  worker.check();
});

it("checks only the edited penalty row and no rows on a subsequent undo", () => {
  const input = rows();
  input[299] = fresh(299);
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(299, 1, { ...input[299], penalty: "DNF" });
  const penalized = worker.request();
  expect(checked.mock.calls).toEqual([[1]]);
  expect(penalized).toEqual(full(input));
  checked.mockClear();
  worker.edit(299, 1);
  const removed = worker.request();
  expect(checked).not.toHaveBeenCalled();
  expect(removed).toEqual(full(input));
});

it("coalesces suffix replacements inside and before the pending range", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300, 4), fresh(301, 3), fresh(302, 2));
  worker.edit(301, 2, fresh(305, 1));
  worker.edit(299, 3, fresh(299, 7), fresh(300, 6));
  worker.edit(300, 1, fresh(300, 5));
  worker.edit(301, 0, fresh(301, 4));
  worker.check();
  worker.edit(298, 4);
  worker.edit(298, 0, fresh(298, 1));
  worker.check();
});

it("never rewinds by flattened position after a middle insertion", () => {
  const input = rows();
  input[299] = fresh(299, 1);
  const worker = scenario(input);
  worker.edit(0, 0, fresh(400, 2));
  worker.edit(300, 1);
  worker.check();
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "new-400" } } });
});

it("can replace the entire prefix with earlier timestamps and append before a query", () => {
  const worker = scenario();
  const earlier = rows(256).map((s, i) => ({ ...s, localCreatedAt: i - 500 }));
  worker.edit(0, 300, ...earlier);
  worker.edit(256, 0, fresh(-1));
  worker.check();
});

it("uses zero for missing times and replays a change in the sign of zero", () => {
  const input = rows().map(s => ({ ...s, localCreatedAt: undefined }));
  const worker = scenario(input);
  worker.edit(300, 0, fresh(0, 1));
  worker.check();
  worker.edit(300, 1, fresh(-0, 1));
  worker.check();
  worker.edit(0, 0, { ...fresh(0, 1), id: "first" });
  worker.check();
});

it("matches full replay after seeded bursts of mixed session changes", () => {
  const input = rows(420);
  const worker = scenario(input);
  for (const [i, solve] of history(360).entries()) {
    const n = input.length;
    const index = solve.millis % n;
    const next = { ...fresh(500 + i), ...solve, id: String(i % 3) };
    switch (solve.millis % 10) {
      case 0: worker.edit(index, 1); break;
      case 1: worker.edit(index, 1, { ...input[index], penalty: "DNF" }); break;
      case 2: worker.edit(n - 1, 1, { ...input[n - 1], penalty: "+2" }); break;
      case 3: worker.edit(index, 0, { ...next, localCreatedAt: index }); break;
      case 4: worker.edit(n - 1, 1); break;
      case 5: worker.edit(index, 0, next); break;
      case 6: worker.edit(index, 1, { ...input[index], reviewed: true }); break;
      default: worker.edit(n, 0, next);
    }
    if (i % 3 === 2) worker.check();
  }
});

it("rejects sparse inserts before changing the owned dataset or queue", () => {
  const worker = scenario();
  worker.edit(300, 0, fresh(300));
  const insert = new Array<Row>(2);
  insert[1] = fresh(301);
  expect(worker.patch([{ event: "A", start: 301, remove: 0, insert }]))
    .toMatchObject({ type: "error", datasetVersion: 2 });
  worker.check();
});

it("invalidates a committed middle PB on an in-place penalty replacement", () => {
  const input = rows();
  input[40] = fresh(40, 1);
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300, 2));
  worker.check();
  worker.edit(40, 1, { ...input[40], penalty: "DNF" });
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "new-300" } } });
  worker.check();
});

it("compares every displaced row in a mixed metadata and duration edit", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300, 10));
  worker.check();
  worker.edit(297, 3, { ...input[297], reviewed: true }, input[298], { ...input[299], millis: 1, penalty: null });
  expect(worker.request()).toMatchObject({ currentRecords: { single: { valueMs: 1 } } });
  worker.check();
});

it("retains queued inputs through metadata-only edits without another chronology scan", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300, 2));
  worker.edit(301, 0, fresh(301, 1));
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(299, 3, ...input.slice(299).map(s => ({ ...s, reviewed: true })));
  const actual = worker.request();
  expect(checked).not.toHaveBeenCalled();
  expect(actual).toEqual(full(input));
});

it("replays an in-place backfill tied with the newest interleaved solve", () => {
  const input = rows();
  input.push(...input.splice(0, 150));
  const worker = scenario(input);
  worker.edit(150, 0, { ...fresh(301), id: "later" });
  worker.edit(10, 0, { ...fresh(301), id: "earlier" });
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "earlier" } } });
  worker.check();
});

it("preserves the pending queue after a rejected update to another session", () => {
  const input = rows();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(300, 4));
  worker.edit(301, 0, fresh(301, 3));
  const failed = worker.patch([
    { event: "A", start: 300, remove: 2, insert: [] },
    { event: "B", start: 1, remove: 0, insert: [fresh(500)] },
  ]);
  expect(failed).toMatchObject({ type: "error", datasetVersion: 3 });
  worker.edit(302, 0, fresh(302, 2));
  worker.check();
});

function newerFirst() {
  const input = rows();
  input[299] = fresh(299);
  return input.slice(150).concat(input.slice(0, 150));
}

it("checks only the corrected row on first write and on repeated in-place edits", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  for (const penalty of ["DNF", "+2", null] as const) {
    worker.edit(149, 1, { ...input[149], penalty });
    const result = worker.request();
    expect(checked.mock.calls).toEqual([[1]]);
    expect(result).toEqual(full(input));
    checked.mockClear();
  }
});

it("undoes successive physical middle rows without rechecking retained durations", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  for (let i = 149; i >= 140; i--) {
    worker.edit(i, 1);
    const result = worker.request();
    expect(checked).not.toHaveBeenCalled();
    expect(result).toEqual(full(input));
  }
});

it("coalesces a correction burst across pending and committed multi-session solves", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(150, 0, fresh(300, 30), fresh(301, 20));
  worker.edit(151, 1, fresh(302, 10));
  worker.edit(151, 1);
  worker.edit(150, 1);
  worker.edit(149, 1, { ...input[149], penalty: "DNF" });
  worker.edit(150, 0, fresh(303, 2));
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[30], [20], [10], [1], [2]]);
  expect(result).toStrictEqual(full(input));
  worker.check();
});

it("replays the earlier tied maximum without checking unaffected durations", () => {
  const input = newerFirst();
  input[148] = { ...fresh(299, 3), id: "earlier-tie" };
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(148, 1, { ...input[148], millis: 0 });
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[0]]);
  expect(result).toStrictEqual(full(input));
});

it("does not mistake a backdated replacement for a newest solve or leak an old PB", () => {
  const input = newerFirst();
  const worker = scenario(input);
  worker.edit(149, 1, fresh(299, 4));
  worker.edit(149, 1, { ...fresh(5, 2), id: "backfill" });
  worker.check();
  worker.edit(149, 1, { ...fresh(400, 1), id: "promoted" });
  worker.check();
  worker.edit(149, 1);
  worker.check();
});

it("falls back safely when private tail truncation supplies no displaced row", () => {
  const input = newerFirst();
  const worker = scenario(input);
  worker.edit(300, 0, fresh(400, 0));
  worker.check();
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(300, 1);
  const result = worker.request();
  expect(checked).toHaveBeenCalledTimes(input.length);
  expect(result).toStrictEqual(full(input));
});

it("matches replay for seeded newest-solve corrections at varying physical positions", () => {
  const input = newerFirst();
  const worker = scenario(input);
  for (const [i, sample] of history(180).entries()) {
    const index = sample.millis % input.length;
    const solve = { ...fresh(500 + i), ...sample, id: String(i % 5) };
    worker.edit(index, 0, solve);
    const penalty = i % 2 === 0 ? "+2" : "DNF";
    worker.edit(index, 1, { ...solve, penalty });
    if (i % 3 === 0) worker.edit(index, 1);
    if (i % 5 === 0) worker.edit(0, 0, { ...solve, millis: 2 });
    if (i % 7 === 0) worker.edit(index, 1, { ...solve, localCreatedAt: 0 });
    if (i % 4 === 0) worker.check();
  }
  worker.check();
});

it("revalidates a fractional replacement and resumes once it is corrected", () => {
  const input = newerFirst();
  const worker = scenario(input);
  worker.edit(149, 1, fresh(299, 1.5));
  worker.check();
  worker.edit(149, 1, fresh(299, 10));
  worker.check();
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(149, 1, fresh(299, 1));
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[1]]);
  expect(result).toStrictEqual(full(input));
});

it("resets the chronological cut after replacing sessions with a different ordering", () => {
  const input = newerFirst();
  const worker = scenario(input);
  worker.edit(149, 1, fresh(400, 2));
  const restored = input.slice(100).concat(input.slice(0, 100));
  worker.initialize(restored);
  worker.check();
  worker.edit(149, 1, fresh(120, 1));
  worker.check();
  worker.edit(49, 1);
  worker.check();
});

it("admits one replacement in a full queue only after discounting the removed maximum", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const pending = Array.from({ length: MAX_PATCH_ROWS }, (_, i) => fresh(300 + i, 2000 + i));
  worker.edit(150, 0, ...pending);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(149 + MAX_PATCH_ROWS, 1, fresh(300 + MAX_PATCH_ROWS, 0));
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[0]]);
  expect(result).toStrictEqual(full(input));
});

it("does not reuse a removed maximum across a rejected patch and a multi-event retry", () => {
  const input = newerFirst();
  const worker = scenario(input);
  worker.edit(149, 1, fresh(400, 3));
  const replacement = fresh(401, 2);
  const edit = { event: "A", start: 149, remove: 1, insert: [replacement] };
  expect(worker.patch([edit, { event: "B", start: 99, remove: 1, insert: [] }]))
    .toMatchObject({ type: "error", datasetVersion: 2 });
  worker.check();
  const checked = vi.spyOn(wasm, "canStream");
  const result = worker.patch([edit, { event: "B", start: 0, remove: 0, insert: [fresh(10)] }]);
  expect(result).toMatchObject({ type: "result", datasetVersion: 3 });
  expect(checked.mock.calls).toEqual([[2]]);
});

it("preserves the earliest equal record across tied insert, correction and undo", () => {
  const input = newerFirst();
  input[148] = { ...fresh(299, 1), id: "left" };
  input[149] = { ...fresh(299, 1), id: "right" };
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(149, 0, { ...fresh(299, 1), id: "middle" });
  worker.check();
  worker.edit(148, 1, { ...input[148], penalty: "DNF" });
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "middle" } } });
  worker.check();
  worker.edit(149, 1);
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "right" } } });
  worker.check();
  expect(checked.mock.calls).toEqual([[1], [1]]);
});

it("falls back on separated ties and recovers when the gap closes", () => {
  const input = newerFirst();
  input[147] = fresh(299, 2);
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(149, 1, fresh(299, 4));
  worker.check();
  expect(checked).toHaveBeenCalledTimes(input.length);
  worker.edit(148, 1);
  worker.check();
  checked.mockClear();
  worker.edit(148, 1, fresh(299, 0));
  worker.check();
  expect(checked.mock.calls).toEqual([[0]]);
});

it("retains queued tie order through several edits without a record query", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(150, 0, fresh(299, 8), fresh(299, 4));
  worker.edit(149, 1, fresh(299, 6));
  worker.edit(150, 1);
  worker.edit(150, 0, fresh(299, 3));
  worker.edit(152, 0, fresh(299, 2), fresh(300, 1));
  worker.check();
  expect(checked.mock.calls).toEqual([[8], [4], [6], [3], [2], [1]]);
});

it("keeps duplicate IDs and signed zero timestamps in stable replay order", () => {
  const input = rows().map((s, i) => ({ ...s, localCreatedAt: i - 400 }));
  const worker = scenario(input);
  worker.edit(10, 0, { ...fresh(0, 3), localCreatedAt: undefined }, fresh(-0, 2));
  worker.check();
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(10, 1, fresh(-0, 1));
  worker.check();
  worker.edit(11, 1);
  worker.check();
  expect(checked.mock.calls).toEqual([[1]]);
});

it("matches full replay across seeded bursts inside a moving tied group", () => {
  const input = newerFirst();
  const worker = scenario(input);
  let width = 1;
  for (const [i, sample] of history(240).entries()) {
    const index = 149 + sample.millis % width;
    const solve = { ...fresh(299), ...sample, id: String(i % 3) };
    if (i % 5 < 2) {
      worker.edit(index, 0, solve);
      width++;
    } else if (i % 5 === 2) {
      worker.edit(index, 1);
      width--;
    } else {
      worker.edit(index, 1, solve);
    }
    if (i % 4 === 3) worker.check();
  }
  worker.check();
});

it("replays a tied replacement that becomes newer than its right neighbor", () => {
  const input = newerFirst();
  input[148] = fresh(299, 3);
  const worker = scenario(input);
  worker.edit(148, 1, fresh(301, 1));
  worker.check();
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "new-299" } } });
});

it("discards queued tied rows when a different session snapshot is initialized", () => {
  const input = newerFirst();
  const worker = scenario(input);
  worker.edit(149, 0, fresh(299, 0), fresh(299, 2));
  const restored = newerFirst();
  restored[148] = fresh(299, 3);
  worker.initialize(restored);
  worker.check();
  worker.edit(149, 1);
  worker.check();
});

it("repairs a recent personal best across first write, in-place penalties and deletion", () => {
  const input = newerFirst();
  input[139] = fresh(289, 0);
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  for (const penalty of ["DNF", "+2", null] as const) {
    worker.edit(139, 1, { ...input[139], penalty });
    const result = worker.request();
    expect(checked.mock.calls).toEqual([[0]]);
    expect(result).toStrictEqual(full(input));
    checked.mockClear();
  }
  worker.edit(139, 1);
  const result = worker.request();
  expect(checked).not.toHaveBeenCalled();
  expect(result).toStrictEqual(full(input));
});

it("combines pending corrections, removals and appends before a single rewind", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(150, 0, fresh(300, 8), fresh(301, 7));
  worker.edit(148, 1, fresh(298, 6));
  worker.edit(150, 1, fresh(300, 5));
  worker.edit(147, 1);
  worker.edit(147, 1);
  worker.edit(120, 1, fresh(270, 4));
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[8], [7], [6], [5], [4]]);
  expect(result).toStrictEqual(full(input));
  worker.check();
});

it("uses raw positions to distinguish earlier ordered ties with duplicate IDs", () => {
  const input = rows();
  input[290] = input[291] = fresh(290, 2);
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(291, 1, fresh(290, 1));
  worker.edit(290, 1);
  const result = worker.request();
  expect(checked.mock.calls).toEqual([[1]]);
  expect(result).toStrictEqual(full(input));
});

it("rechecks ambiguous interleaved ties and supports the next unambiguous correction", () => {
  const input = newerFirst();
  input[139] = input[230] = fresh(289, 2);
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(139, 1, fresh(289, 1));
  const result = worker.request();
  expect(checked.mock.calls.length).toBeGreaterThanOrEqual(input.length);
  expect(result).toStrictEqual(full(input));
  checked.mockClear();
  worker.edit(148, 1, fresh(298, 0));
  const next = worker.request();
  expect(checked.mock.calls).toEqual([[0]]);
  expect(next).toStrictEqual(full(input));
});

it("matches independent replay across bursts of distributed recent edits and session resets", () => {
  let input = newerFirst();
  const worker = scenario(input);
  for (const [i, sample] of history(240).entries()) {
    const index = sample.millis % input.length;
    if (i % 5 === 0) worker.edit(index, 1);
    else worker.edit(index, 1, { ...input[index], ...sample, id: String(i % 3) });
    if (i % 6 === 0) worker.edit(index, 0, fresh(500 + i, i));
    if (i % 7 === 0) worker.check();
    if (i === 119) {
      input = rows(320);
      worker.initialize(input);
      worker.check();
    }
  }
  worker.check();
});

it("reassigns a recent tied record after a penalty and deletion without rescanning durations", () => {
  const input = newerFirst();
  for (const [index, id] of ["first", "second", "third"].entries()) {
    input[137 + index] = { ...fresh(289, 1), id };
  }
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(137, 1, { ...input[137], penalty: "DNF" });
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "second" } } });
  worker.check();
  worker.edit(138, 1);
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "third" } } });
  worker.check();
  expect(checked.mock.calls).toEqual([[1]]);
});

it("repairs a former maximum after queued appends make it an earlier tie", () => {
  const input = newerFirst();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(150, 0, fresh(299, 5), fresh(299, 4));
  worker.edit(152, 0, fresh(300, 3), fresh(301, 2));
  worker.edit(150, 1, fresh(299, 1));
  worker.edit(149, 1);
  worker.edit(150, 1, fresh(299, 0));
  worker.check();
  expect(checked.mock.calls).toEqual([[5], [4], [3], [2], [1], [0]]);
});

it("invalidates a queued tied correction when a session reload splits the group", () => {
  const input = newerFirst();
  input[138] = fresh(289, 2);
  const worker = scenario(input);
  worker.edit(138, 1, fresh(289, 0));
  const restored = newerFirst();
  restored[235] = fresh(289, 3);
  worker.initialize(restored);
  worker.check();
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(139, 1, fresh(289, 4));
  // Isolate query-time revalidation from the initial replacement check.
  checked.mockClear();
  worker.check();
  expect(checked.mock.calls).toEqual(restored.map(row => [row.millis]));
});

it("matches replay during seeded bursts across multiple earlier groups with repeated IDs", () => {
  const input = newerFirst().map(s => ({
    ...s, localCreatedAt: Math.floor((s.localCreatedAt ?? 0) / 5), id: String(s.millis % 3),
  }));
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  let replacements = 0;
  for (const [i, sample] of history(210).entries()) {
    const index = sample.millis % 100;
    if (i % 7 === 0) worker.edit(index, 1);
    else {
      worker.edit(index, 1, { ...input[index], ...sample, millis: i + 1 });
      replacements++;
    }
    if (i % 6 === 5) worker.check();
  }
  expect(checked).toHaveBeenCalledTimes(replacements);
});

it("treats missing and signed zero times as a single earlier group in raw order", () => {
  const input = newerFirst();
  input[2] = { ...fresh(0, 1), localCreatedAt: undefined };
  input[3] = fresh(-0, 1);
  input[150] = fresh(150);
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(3, 1, fresh(0, 2));
  worker.edit(2, 1);
  worker.check();
  expect(checked.mock.calls).toEqual([[2]]);
});

function historicalRows() {
  const input = rows(2600);
  return input.slice(1300).concat(input.slice(0, 1300));
}

it("keeps a historical edit lazy and validates no unchanged solves on query", () => {
  const input = historicalRows();
  const worker = scenario(input);
  const checked = vi.spyOn(wasm, "canStream");
  worker.edit(120, 1, fresh(1420, 1));
  checked.mockClear();
  worker.check();
  worker.edit(120, 1);
  worker.check();
  expect(checked).not.toHaveBeenCalled();
  worker.edit(1299, 0, fresh(2600, 2));
  worker.check();
  expect(checked.mock.calls).toEqual([[2]]);
});

it("compares the original committed history after a second structural edit before query", () => {
  const input = historicalRows();
  const worker = scenario(input);
  worker.edit(20, 1, fresh(1320, 0));
  worker.edit(40, 1);
  const checked = vi.spyOn(wasm, "canStream");
  worker.check();
  expect(checked).toHaveBeenCalledTimes(input.length);
  worker.edit(20, 1);
  worker.check();
});

it("avoids a historical shortcut with an unqueried append or truncated prefix", () => {
  const input = historicalRows();
  const worker = scenario(input);
  worker.edit(1300, 0, fresh(2600, 1));
  worker.edit(40, 1, fresh(1340, 2));
  worker.check();
  worker.edit(1300, 1);
  worker.edit(40, 1);
  worker.check();
});

it("drops a deferred historical deletion on event switches and session replacement", () => {
  const input = historicalRows();
  const worker = scenario(input);
  const other = rows(2600);
  worker.initialize(input, other);
  worker.check();
  worker.edit(30, 1);
  expect(worker.request("B")).toStrictEqual(full(other));
  worker.check();
  worker.edit(60, 1, fresh(1361, 0));
  worker.initialize(rows(2599));
  worker.check();
});

it("preserves stable order for old pairs and rechecks a split pair", () => {
  const input = historicalRows();
  input[60] = fresh(1361, 1);
  input[61] = { ...fresh(1361, 1), id: "later" };
  input[150] = input[170] = fresh(1470, 2);
  const worker = scenario(input);
  worker.edit(60, 1, { ...input[60], penalty: "DNF" });
  const checked = vi.spyOn(wasm, "canStream");
  worker.check();
  expect(checked).not.toHaveBeenCalled();
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "later" } } });
  worker.edit(170, 1);
  worker.check();
  expect(checked).toHaveBeenCalledTimes(input.length);
});

it("matches full replay after seeded historical corrections, deletions and appends", () => {
  const input = rows(1800);
  const worker = scenario(input);
  for (const [i, sample] of history(120).entries()) {
    const index = sample.millis % 680;
    if (i % 6 === 0) worker.edit(index, 1);
    else if (i % 6 === 1) worker.edit(input.length, 0, fresh(2000 + i, sample.millis));
    else worker.edit(index, 1, {
      ...input[index], ...sample, id: String(i % 7), millis: i % 11 ? sample.millis : 200 - i,
    });
    worker.check();
  }
});

it("rechecks retimed and fractional historical solves before resuming integer replay", () => {
  const input = historicalRows();
  const worker = scenario(input);
  worker.edit(60, 1, fresh(1360, 1.5));
  worker.check();
  worker.edit(60, 1, fresh(1360, 1));
  worker.check();
  worker.edit(60, 1, fresh(5, 0));
  worker.check();
  worker.edit(60, 1);
  worker.check();
});

it("retains a deferred historical replacement across a metadata-only change", () => {
  const input = historicalRows();
  const worker = scenario(input);
  worker.edit(130, 1, fresh(1430, 1));
  worker.edit(130, 1, { ...input[130], note: "practice" });
  const checked = vi.spyOn(wasm, "canStream");
  worker.check();
  expect(checked).not.toHaveBeenCalled();
});

it("retains a later penalty change in a merged queue with duplicate IDs", () => {
  const input = rows(1100).map(s => ({ ...s, id: "same", penalty: null as Row["penalty"] }));
  input.push(...input.splice(0, 550));
  input[510].millis = 1;
  const worker = scenario(input);
  worker.edit(10, 1, { ...input[10], millis: 25000 });
  worker.edit(510, 1, { ...input[510], penalty: "DNF" });
  worker.check();
  worker.edit(510, 1, { ...input[510], penalty: null });
  worker.check();
});

it("replays a deletion plus a different replacement before resuming appends", () => {
  const input = rows(1250);
  const worker = scenario(input);
  worker.edit(250, 1);
  worker.edit(1200, 1, fresh(1201, 0));
  worker.check();
  worker.edit(input.length, 0, fresh(1250, 1));
  worker.check();
  worker.edit(1200, 1);
  worker.check();
});

it("keeps earlier equal winners stable across queued repair and a later session reload", () => {
  const input = rows(1300);
  input.push(...input.splice(0, 650));
  input[137] = { ...fresh(788), id: "first" };
  input[138] = { ...fresh(788), id: "second" };
  const worker = scenario(input);
  worker.edit(137, 1, { ...input[137], penalty: "DNF" });
  worker.check();
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "second" } } });
  worker.edit(137, 1, { ...input[137], penalty: null });
  worker.check();
  expect(worker.request()).toMatchObject({ currentRecords: { single: { solveId: "first" } } });
  worker.edit(137, 1);
  worker.initialize(rows(1299));
  worker.check();
});

it("matches full replay across seeded bursts straddling both strategy boundaries", () => {
  const input = rows(2400);
  input.push(...input.splice(0, 1200));
  const worker = scenario(input);
  const distances = [159, 160, 161, 512, 1023, 1024];
  let newest = 1199;
  for (const [step, sample] of history(120).entries()) {
    const index = newest - distances[step % distances.length];
    if (step % 5 === 0) {
      worker.edit(index, 1);
      newest--;
    } else {
      worker.edit(index, 1, { ...input[index], ...sample });
    }
    if (step % 7 === 0) worker.edit(newest - 1, 1, { ...input[newest - 1], millis: step + 1 });
    if (step % 4 === 0) worker.edit(++newest, 0, fresh(2400 + step, sample.millis));
    worker.check();
  }
});
