import { expect, it } from "vitest";
import { applyPatch, createWorkerPatcher, MAX_PATCH_ROWS } from "../datasetPatch";
import { PROTOCOL_VERSION, type PatchMessage, type SolveChange, type WorkerDataset } from "../protocol";

const row = (id: string) => ({ id, cubeDimension: "A", millis: 12000 });
const change = (start: number, remove: number, ...insert: string[]): SolveChange =>
  ({ event: "A", start, remove, insert: insert.map(row) });
function patch(baseVersion: number, ...changes: SolveChange[]): PatchMessage {
  return { type: "patch", protocolVersion: PROTOCOL_VERSION,
    baseVersion, datasetVersion: baseVersion + 1, changes };
}

function start() {
  const apply = createWorkerPatcher();
  const input = [row("a")];
  Object.freeze(input);
  const snapshot: WorkerDataset = { solvesByEvent: { A: input, B: input }, competitions: [] };
  const { dataset } = apply(snapshot, 1, patch(1, change(1, 0, "b")));
  return { apply, input, dataset, rows: dataset.solvesByEvent.A };
}

it("detaches the first write and never mutates aliased initialize arrays", () => {
  const { apply, input, dataset, rows } = start();
  expect(rows).not.toBe(input);
  expect(dataset.solvesByEvent.B).toBe(input);
  const next = apply(dataset, 2, patch(2, change(2, 0, "c")));
  expect(next.dataset.solvesByEvent.A).toBe(rows);
  expect(rows.map(r => r.id)).toEqual(["a", "b", "c"]);
  expect(input).toEqual([row("a")]);
});

it("reuses storage across consecutive appends and undo without returning a removed array", () => {
  const { apply, dataset, rows } = start();
  const added = apply(dataset, 2, patch(2, change(2, 0, "c", "d")));
  expect(added.displaced).toBeUndefined();
  const undone = apply(added.dataset, 3, patch(3, change(1, 3)));
  expect(undone.displaced).toBeUndefined();
  expect(undone.dataset.solvesByEvent.A).toBe(rows);
  expect(rows).toEqual([row("a")]);
});

it("returns the exact old positions for middle replacements with duplicate IDs", () => {
  const { apply, dataset, rows } = start();
  const before = rows[1];
  const replacement = change(1, 1, "b");
  replacement.insert[0].penalty = "DNF";
  const result = apply(dataset, 2, patch(2, replacement));
  expect(result.displaced?.[0]).toBe(before);
  expect(result.displaced?.[0].penalty).toBeUndefined();
  expect(rows[1]).toBe(replacement.insert[0]);
  expect(result.dataset.solvesByEvent.A).toBe(rows);
});

it("rejects stale or out-of-range writes without poisoning the next valid edit", () => {
  const { apply, dataset, rows } = start();
  for (const invalid of [patch(1, change(1, 1)), patch(2, change(3, 0, "x")), patch(2, change(1, 2))]) {
    expect(() => apply(dataset, 2, invalid)).toThrow();
    expect(rows.map(r => r.id)).toEqual(["a", "b"]);
  }
  const result = apply(dataset, 2, patch(2, change(0, 1)));
  expect(result.dataset.solvesByEvent.A).toBe(rows);
  expect(rows).toEqual([row("b")]);
});

it("stages multiple events atomically even after taking ownership of the first", () => {
  const { apply, dataset, rows } = start();
  const invalid = patch(2, change(0, 2), { ...change(2, 1), event: "B" });
  expect(() => apply(dataset, 2, invalid)).toThrow(/range/);
  expect(rows.map(r => r.id)).toEqual(["a", "b"]);
  const valid = patch(2, change(0, 2), { ...change(0, 1), event: "B" });
  const result = apply(dataset, 2, valid).dataset;
  expect(result.solvesByEvent).toEqual({ A: [], B: [] });
  expect(rows).toHaveLength(2);
  const next = apply(result, 3, patch(3, change(0, 0, "g")));
  expect(next.dataset.solvesByEvent.A).toBe(result.solvesByEvent.A);
});

it("limits in-place insertions and avoids retaining huge deletion ranges", () => {
  const { apply, dataset, rows } = start();
  const insert = Array.from({ length: MAX_PATCH_ROWS }, (_, i) => row(String(i)));
  const atLimit = apply(dataset, 2, patch(2, { ...change(1, 0), insert }));
  expect(atLimit.dataset.solvesByEvent.A).toBe(rows);
  expect(rows.slice(1, -1)).toEqual(insert);
  const removed = apply(atLimit.dataset, 3, patch(3, change(0, MAX_PATCH_ROWS + 1)));
  expect(removed.dataset.solvesByEvent.A).not.toBe(rows);
  expect(removed.displaced).toBeUndefined();
  expect(removed.dataset.solvesByEvent.A).toEqual([row("b")]);
  const large = apply(removed.dataset, 4, patch(4, { ...change(1, 0), insert: [...insert, row("end")] }));
  expect(large.dataset.solvesByEvent.A).not.toBe(removed.dataset.solvesByEvent.A);
  expect(large.dataset.solvesByEvent.A).toHaveLength(MAX_PATCH_ROWS + 2);
});

it("keeps competition-only patches independent of solve ownership", () => {
  const { apply, dataset, rows } = start();
  const competitions = [{ id: "round", competitionName: "Trial", date: "2026-01-01",
    event: "A", bestMs: 1, averageMs: 2, source: "manual", wcaCompetitionId: null,
    wcaRoundId: null, roundLabel: null, wcaId: null }];
  const updated = apply(dataset, 2, { ...patch(2), competitions }).dataset;
  expect(updated.competitions).toBe(competitions);
  const kept = apply(updated, 3, patch(3, change(2, 0, "c"))).dataset;
  expect(kept.competitions).toBe(competitions);
  const cleared = apply(kept, 4, { ...patch(4, change(1, 1)), competitions: [] }).dataset;
  expect(cleared.solvesByEvent.A).toBe(rows);
  expect(cleared.competitions).toHaveLength(0);
});

it("matches immutable replacement for every range and small batch in a short history", () => {
  for (let startAt = 0; startAt <= 6; startAt++) {
    for (let remove = 0; remove <= 6 - startAt; remove++) {
      for (let add = 0; add <= 6; add++) {
        const { apply, dataset } = start();
        const current = apply(dataset, 2, patch(2, change(2, 0, "a", "c", "d", "b"))).dataset;
        const update = patch(3, change(startAt, remove, ...Array<string>(add).fill("a")));
        const expected = applyPatch(structuredClone(current), 3, update);
        expect(apply(current, 3, update).dataset).toStrictEqual(expected);
      }
    }
  }
});

it("never borrows mutable storage from another worker or an earlier snapshot", () => {
  const { dataset, rows } = start();
  const restarted = createWorkerPatcher();
  const next = restarted(dataset, 2, patch(2, change(0, 1, "replacement")));
  expect(next.dataset.solvesByEvent.A).not.toBe(rows);
  expect(rows.map(r => r.id)).toEqual(["a", "b"]);
  const last = restarted(next.dataset, 3, patch(3, change(1, 1, "edited")));
  expect(last.dataset.solvesByEvent.A).toBe(next.dataset.solvesByEvent.A);
  expect(rows.map(r => r.id)).toEqual(["a", "b"]);
});

it("matches immutable application through 1,000 alternating event edits", () => {
  const { apply, dataset } = start();
  let actual = dataset;
  let reference = structuredClone(dataset);
  let seed = 42;
  function index(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  }
  function range(event: string): SolveChange {
    const size = reference.solvesByEvent[event].length;
    const startAt = index(size + 1);
    const remove = index(Math.min(size - startAt, 6) + 1);
    const insert = Array.from({ length: index(6) }, () => ({
      id: String(index(5)), cubeDimension: event, millis: index(10000), reviewed: index(2) === 1,
    }));
    return { event, start: startAt, remove, insert };
  }
  for (let v = 2; v < 1002; v++) {
    const edits = v % 13 === 0 ? [range("A"), range("B")] : [range(v % 2 ? "A" : "B")];
    const update = patch(v, ...edits);
    actual = apply(actual, v, update).dataset;
    reference = applyPatch(reference, v, structuredClone(update));
    expect(actual).toStrictEqual(reference);
  }
});
