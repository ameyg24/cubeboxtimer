import { afterEach, expect, it, vi } from "vitest";
import { history } from "../../../scripts/rollingData";
import { computeRecordHistory, toChronological } from "../../analytics/records";
import type { TimedSolve } from "../../analytics/records";
import * as wasm from "../../analytics/rollingWasm";
import { createRecordCache } from "../recordCache";

const data = (n = 360): TimedSolve[] =>
  history(n).map((s, i) => ({ ...s, id: String(i), localCreatedAt: i }));
const full = (solves: TimedSolve[]) => computeRecordHistory(toChronological(solves));

afterEach(() => vi.restoreAllMocks());

function observeUpdates() {
  const create = wasm.createRecordKernel;
  const pushed = vi.fn(), seeded = vi.fn();
  vi.spyOn(wasm, "createRecordKernel").mockImplementation(() => {
    const kernel = create()!;
    return {
      resetRecords: kernel.resetRecords,
      recordBest: kernel.recordBest,
      pushRecords(ms, penalty) {
        pushed(ms);
        return kernel.pushRecords(ms, penalty);
      },
      seedRecords(ms, penalty, distance) {
        seeded(distance);
        return kernel.seedRecords(ms, penalty, distance);
      },
    };
  });
  return { pushed, seeded };
}

it("reuses the combined kernel even with fresh objects and changed review metadata", () => {
  const rows = data();
  const expected = full(rows);
  const { pushed, seeded } = observeUpdates();
  const cache = createRecordCache();
  cache.compute("A", rows.slice(0, -1));
  pushed.mockClear();
  const fresh = rows.map(s => ({ ...s, reviewed: true }));
  expect(cache.compute("A", fresh)).toEqual(expected);
  expect(pushed.mock.calls.flat()).toEqual([rows[rows.length - 1].millis]);
  expect(seeded).not.toHaveBeenCalled();
  pushed.mockClear();
  expect(cache.compute("A", structuredClone(rows))).toEqual(expected);
  expect(pushed).not.toHaveBeenCalled();
});

it("reuses earlier PBs and seeds just the preceding n-1 solves per window", () => {
  const rows = data();
  const edit = rows.map((s, i) => i === 350 ? { ...s, penalty: "DNF" as const, millis: 1 } : s);
  const expected = full(edit);
  const { pushed, seeded } = observeUpdates();
  const cache = createRecordCache();
  cache.compute("A", rows);
  pushed.mockClear();
  expect(cache.compute("A", edit)).toEqual(expected);
  expect(pushed).toHaveBeenCalledTimes(10);
  expect(seeded.mock.calls.flat()).toEqual(Array.from({ length: 99 }, (_, i) => 99 - i));
});

it("removes deleted records and computes the next PB against surviving marks", () => {
  const cache = createRecordCache();
  const rows = data().map((s, i) => ({ ...s, penalty: null, millis: 30000 - i }));
  cache.compute("A", rows);
  rows.length = 270;
  expect(cache.compute("A", rows)).toEqual(full(rows));
  rows.push({ ...rows[269], millis: 29700, id: "replacement" });
  expect(cache.compute("A", rows)).toEqual(full(rows));
});

it("matches stable time ordering across session inserts, ties and timestamp edits", () => {
  const cache = createRecordCache();
  const rows = data();
  const grouped = [...rows.slice(120), ...rows.slice(0, 120)];
  const before = structuredClone(grouped);
  expect(cache.compute("A", grouped)).toEqual(full(rows));
  expect(grouped).toEqual(before);
  grouped.splice(240, 0, { millis: 1, id: "new", localCreatedAt: 360 });
  expect(cache.compute("A", grouped)).toEqual(full(grouped));
  grouped[240].localCreatedAt = 1;
  grouped.push({ millis: 1, id: "tie", localCreatedAt: 1 });
  expect(cache.compute("A", grouped)).toEqual(full(grouped));
});

it("detects mutations without relying on object identity, unique timestamps or unique IDs", () => {
  const cache = createRecordCache();
  const rows = data().map(s => ({ ...s, id: "duplicate", localCreatedAt: 0 }));
  cache.compute("A", rows);
  rows[0].id = "corrected";
  rows[12].millis = 1;
  rows[12].penalty = null;
  expect(cache.compute("A", rows)).toEqual(full(rows));
  rows[12].penalty = "DNF";
  expect(cache.compute("A", rows)).toEqual(full(rows));
});

it("discards partial updates before falling back on a fractional import", () => {
  const cache = createRecordCache();
  const rows = data();
  cache.compute("A", rows.slice(0, 300));
  rows[350] = { id: "import", millis: 0.25, localCreatedAt: 350 };
  expect(cache.compute("A", rows)).toEqual(full(rows));
  rows[350].millis = 15000;
  expect(cache.compute("A", rows)).toEqual(full(rows));
});

it("can shrink below the streaming threshold and grow again", () => {
  const cache = createRecordCache();
  const rows = data();
  for (const size of [255, 256, 257, 100, 0, 260]) {
    const sample = rows.slice(0, size);
    expect(cache.compute("A", sample)).toEqual(full(sample));
  }
});

it("returns the reference result if a streaming window cannot be created", () => {
  const rows = data();
  const expected = full(rows);
  vi.spyOn(wasm, "createRecordKernel").mockReturnValue(null);
  expect(createRecordCache().compute("A", rows)).toEqual(expected);
});

it("agrees with full replay after each mutation in a seeded mixed workload", () => {
  const cache = createRecordCache();
  const rows = data(350);
  const incoming = data(120);
  for (const [step, solve] of incoming.entries()) {
    const index = solve.millis % rows.length;
    const next = { ...solve, id: "new-" + step, localCreatedAt: 350 + step };
    switch (step % 5) {
      case 0: rows.push(next); break;
      case 1: rows[index].penalty = step % 2 ? "DNF" : "+2"; break;
      case 2: rows.splice(index, 1); break;
      case 3: rows[index].localCreatedAt = step; break;
      case 4: rows.splice(index, 0, { ...next, localCreatedAt: index }); break;
    }
    expect(cache.compute("A", rows), "step " + step).toEqual(full(rows));
  }
});

it("requires exact ownership before skipping validation of a same-size array", () => {
  const cache = createRecordCache();
  const input = data();
  cache.computeOwned("A", input);
  const replacement = input.slice();
  replacement[0] = { ...replacement[0], millis: 1, penalty: null };
  expect(cache.computeOwned("A", replacement)).toEqual(full(replacement));
  replacement[0].millis = 3;
  expect(cache.compute("A", replacement)).toEqual(full(replacement));
});

it("isolates repeated owned snapshots from downstream mutation", () => {
  const cache = createRecordCache();
  const input = data();
  const first = cache.computeOwned("A", input);
  first.history.length = 0;
  first.currentRecords.single!.valueMs = -1;
  const second = cache.computeOwned("A", input);
  expect(second).toEqual(full(input));
  second.history[0].solveId = "changed";
  expect(cache.computeOwned("A", input)).toEqual(full(input));
});

function queuedHistory() {
  const { pushed, seeded } = observeUpdates();
  const cache = createRecordCache();
  let rows = data(1300).map(s => ({ ...s, millis: 10000, penalty: null, cubeDimension: "A" }));
  cache.computeOwned("A", rows);
  pushed.mockClear();
  function edit(start: number, remove: number, ...insert: typeof rows) {
    rows = rows.slice();
    rows.splice(start, remove, ...insert);
    cache.update({ A: rows }, [{ event: "A", start, remove, insert }]);
  }
  function check() {
    expect(cache.computeOwned("A", rows)).toStrictEqual(full(rows));
  }
  return { pushed, seeded, edit, check, original: rows };
}

it.each([159, 160, 161, 512, 1023, 1024])("selects replay for a replacement %i solves back", distance => {
  const { pushed, edit, check, original } = queuedHistory();
  const index = original.length - 1 - distance;
  edit(index, 1, { ...original[index], millis: 12000 });
  expect(pushed).not.toHaveBeenCalled();
  check();
  expect(pushed).toHaveBeenCalledTimes(distance < 160 ? distance + 1 : 100);
  pushed.mockClear();
  check();
  expect(pushed).not.toHaveBeenCalled();
});

it.each([159, 160, 1023, 1024])("aligns retained rows after deletion %i solves back", distance => {
  const { pushed, edit, check, original } = queuedHistory();
  const index = original.length - 1 - distance;
  edit(index, 1);
  check();
  expect(pushed).toHaveBeenCalledTimes(distance < 160 ? distance : 99);
  pushed.mockClear();
  edit(original.length - 1, 0, { ...original[0], localCreatedAt: 1300, millis: 500 });
  check();
  expect(pushed).toHaveBeenCalledTimes(1);
});

it("uses one repair for repeated corrections to a queued solve", () => {
  const { pushed, edit, check, original } = queuedHistory();
  for (const millis of [15000, 1, 12000]) edit(600, 1, { ...original[600], millis });
  check();
  expect(pushed).toHaveBeenCalledTimes(100);
});

it("treats a replacement followed by removal of the same solve as one deletion", () => {
  const { pushed, edit, check, original } = queuedHistory();
  edit(600, 1, { ...original[600], millis: 1 });
  edit(600, 1);
  check();
  expect(pushed).toHaveBeenCalledTimes(99);
});

it("replays both changes when a later update alters the last queued row", () => {
  const { pushed, edit, check, original } = queuedHistory();
  edit(600, 1, { ...original[600], millis: 12000 });
  edit(1299, 1, { ...original[1299], millis: 1 });
  check();
  expect(pushed).toHaveBeenCalledTimes(700);
});

it("cannot mistake two removals for a single deletion", () => {
  const { pushed, edit, check } = queuedHistory();
  edit(600, 1);
  edit(700, 1);
  check();
  expect(pushed).toHaveBeenCalledTimes(698);
});

it.each(["id", "millis", "localCreatedAt"] as const)("rejects a second change to follower %s", field => {
  const { pushed, edit, check, original } = queuedHistory();
  edit(400, 1, { ...original[400], millis: 20000 });
  const next = { ...original[850], [field]: field === "id" ? "new" : 849 };
  edit(850, 1, next);
  check();
  expect(pushed).toHaveBeenCalledTimes(900);
});
