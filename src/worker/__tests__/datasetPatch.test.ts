import { appendSolve, patchSolve, removeSolve } from "../../storage/solveEdits";
import { expect, it } from "vitest";
import { applyPatch, changedRange, datasetMessage } from "../datasetPatch";
import type { WorkerDataset } from "../protocol";

const event = "3x3x3";
const row = (id: string) => ({ id, cubeDimension: event, millis: 12000 });
const a = row("a"), b = row("b"), c = row("c");
function snapshot(rows: WorkerDataset["solvesByEvent"][string]): WorkerDataset {
  return { solvesByEvent: { [event]: rows }, competitions: [] };
}

it("sends just the appended solve, ignoring a fresh array of unchanged rows", () => {
  const initial = snapshot([a, b]);
  const message = datasetMessage(initial, {
    ...initial, solvesByEvent: { [event]: [a, b, c] },
  }, 2);
  expect(message).toMatchObject({
    type: "patch", baseVersion: 1, datasetVersion: 2,
    changes: [{ event, start: 2, remove: 0, insert: [c] }],
  });
  expect(message).not.toHaveProperty("competitions");
  expect(changedRange(event, [a, b], [a, b])).toBeNull();
});

it("preserves an untouched suffix on middle insertions and deletions", () => {
  expect(changedRange(event, [a, c], [a, b, c])).toEqual({ event, start: 1, remove: 0, insert: [b] });
  expect(changedRange(event, [a, b, c], [a, c])).toEqual({ event, start: 1, remove: 1, insert: [] });
});

it("compares row identities even when IDs and times coincide", () => {
  const edited = { ...a, tags: ["pll"], notes: { phase: "recognition" } };
  const before = snapshot([a, a, a]), after = snapshot([a, edited, a]);
  const message = datasetMessage(before, after, 5);
  if (message.type !== "patch") throw new Error("expected patch");
  expect(message.changes).toEqual([{ event, start: 1, remove: 1, insert: [edited] }]);
  expect(applyPatch(before, 4, structuredClone(message))).toEqual(after);
  expect(before.solvesByEvent[event]).toEqual([a, a, a]);
});

it("uses full snapshots for first sync, event addition, removal and renaming", () => {
  const base = snapshot([a]);
  const expanded = { ...base, solvesByEvent: { ...base.solvesByEvent, other: [] } };
  const renamed = { ...base, solvesByEvent: { other: [b] } };
  expect(datasetMessage(null, base, 1).type).toBe("initialize");
  expect(datasetMessage(base, expanded, 2).type).toBe("initialize");
  expect(datasetMessage(expanded, base, 3).type).toBe("initialize");
  expect(datasetMessage(base, renamed, 4).type).toBe("initialize");
});

it("caps inserted rows across all events without capping removal counts", () => {
  const group = (n: number): WorkerDataset => ({
    competitions: [], solvesByEvent: { a: Array(n).fill(a), b: Array(n).fill(b) },
  });
  expect(datasetMessage(group(0), group(512), 2).type).toBe("patch");
  expect(datasetMessage(group(0), group(513), 2).type).toBe("initialize");
  const before = group(10000);
  const empty = group(0);
  const message = datasetMessage(before, empty, 2);
  if (message.type !== "patch") throw new Error("expected deletion patch");
  expect(applyPatch(before, 1, message)).toEqual(empty);
});

it("replaces competition data independently of the solve groups", () => {
  const initial = snapshot([a]);
  const updated = {
    ...initial, competitions: [{
      id: "round", competitionName: "Open", date: "2026-01-01", event,
      bestMs: 9000, averageMs: 12000, source: "manual",
      wcaCompetitionId: null, wcaRoundId: null, roundLabel: null, wcaId: null,
    }],
  };
  for (const [before, after] of [[initial, updated], [updated, initial]]) {
    const message = datasetMessage(before, after, 2);
    if (message.type !== "patch") throw new Error("expected patch");
    expect(message.changes).toEqual([]);
    expect(applyPatch(before, 1, structuredClone(message))).toEqual(after);
  }
});

it("round-trips every pair of short lists from a shared two-row pool", () => {
  const lists = Array.from({ length: 31 }, (_, index) => {
    const bits = (index + 1).toString(2).slice(1);
    return snapshot([...bits].map(bit => bit === "1" ? a : b));
  });
  for (const before of lists) {
    for (const after of lists) {
      const message = datasetMessage(before, after, 2);
      if (message.type !== "patch") throw new Error("expected patch");
      expect(applyPatch(structuredClone(before), 1, structuredClone(message))).toEqual(after);
    }
  }
});

it("matches a full positional scan for every single edit of short duplicate histories", () => {
  for (let length = 0; length <= 6; length++) {
    for (let mask = 0; mask < 2 ** length; mask++) {
      const rows = Array.from({ length }, (_, i) => (mask >> i) & 1 ? a : b);
      const variants = [appendSolve(rows, a), appendSolve(rows, b)];
      for (let i = 0; i < length; i++) {
        variants.push(removeSolve(rows, i), patchSolve(rows, i, { millis: a.millis }));
      }
      for (const next of variants) {
        expect(changedRange(event, rows, next)).toStrictEqual(changedRange(event, rows, next.slice()));
      }
    }
  }
});

it("accounts for direct inserts against a shared patch budget, including zero", () => {
  const rows = [a, b];
  expect(changedRange(event, rows, appendSolve(rows, c), 0)).toBeUndefined();
  expect(changedRange(event, rows, patchSolve(rows, 1, { millis: 10 }), 0)).toBeUndefined();
  expect(changedRange(event, rows, removeSolve(rows, 0), 0)).toStrictEqual({
    event, start: 0, remove: 1, insert: [],
  });
  const before = snapshot(rows);
  const after = snapshot(appendSolve(rows, c));
  before.solvesByEvent.first = [];
  after.solvesByEvent.first = Array(1024).fill(a);
  expect(datasetMessage(before, after, 2).type).toBe("initialize");
});

it("does not revisit the unchanged prefix of a tracked append", () => {
  let reads = 0;
  const rows = new Proxy([a, b], {
    get(target, key, receiver) {
      if (key === "0" || key === "1") reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const next = appendSolve(rows, c);
  reads = 0;
  expect(changedRange(event, rows, next)).toStrictEqual({ event, start: 2, remove: 0, insert: [c] });
  expect(reads).toBe(0);
  changedRange(event, rows, next.slice());
  expect(reads).toBe(2);
});
