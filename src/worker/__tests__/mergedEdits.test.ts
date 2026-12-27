import { expect, it } from "vitest";
import { appendSolve, patchSolve, removeSolve } from "../../storage/solveEdits";
import type { PersistedSolve } from "../../storage/types";
import { changedRange } from "../datasetPatch";
import { createSessionProjection, projectedEdges } from "../sessionProjection";

const event = "3x3x3";
type Rows = PersistedSolve[];
const row = (id: string): PersistedSolve => ({ id, cubeDimension: event, millis: 12000 });
const a = row("a"), b = row("b"), c = row("c");

function view() {
  const project = createSessionProjection();
  return (...parts: Rows[]) => project(parts.map(rows => ({
    id: "repeated", solves: { [event]: rows },
  })))[event];
}

// Dropping array identity keeps row references intact but forces a full scan.
function check(before: Rows, after: Rows, index?: number) {
  const edges = projectedEdges(before, after);
  if (index !== undefined) expect(edges?.prefix).toBe(index);
  if (edges) {
    expect(edges.prefix + edges.suffix).toBeLessThanOrEqual(Math.min(before.length, after.length));
    expect(before.slice(0, edges.prefix)).toStrictEqual(after.slice(0, edges.prefix));
    expect(before.slice(before.length - edges.suffix)).toStrictEqual(after.slice(after.length - edges.suffix));
  }
  expect(changedRange(event, before, after)).toStrictEqual(changedRange(event, before, after.slice()));
}

it.each([0, 1, 2])("translates append, edit and undo in segment %i", which => {
  const project = view();
  const parts = [[a, b], [b, c, a], [c, b, a, b]];
  const offset = parts.slice(0, which).flat().length;
  const tail = offset + parts[which].length;
  const initial = project(...parts);
  parts[which] = appendSolve(parts[which], c);
  const added = project(...parts);
  check(initial, added, tail);
  parts[which] = patchSolve(parts[which], 0, { penalty: "DNF" });
  const edited = project(...parts);
  check(added, edited, offset);
  parts[which] = removeSolve(parts[which], parts[which].length - 1);
  check(edited, project(...parts), tail);
  expect(initial).toStrictEqual([a, b, b, c, a, c, b, a, b]);
});

it("rejects stale, cloned and independently projected parents", () => {
  const project = view(), other = view();
  const left = [a], right = [c];
  const first = project(left, right);
  const sameRows = other(left, right);
  const next = appendSolve(left, b);
  const middle = project(next, right);
  const last = project(next, patchSolve(right, 0, { millis: 1 }));
  check(first, middle, 1);
  check(middle, last, 2);
  expect(projectedEdges(first, last)).toBeUndefined();
  check(first, last);
  expect(projectedEdges(sameRows, middle)).toBeUndefined();
  check(sameRows, middle);
  check(first.slice(), middle);
  check(first, structuredClone(middle));
});

it("falls back on multiple changed segments and batched local edits", () => {
  const project = view();
  const first = [a], second = [b];
  const before = project(first, second);
  const left = appendSolve(first, c), right = appendSolve(second, a);
  const both = project(left, right);
  check(before, both);
  const twice = appendSolve(appendSolve(left, c), b);
  const next = project(twice, right);
  check(both, next);
  check(next, project(twice, removeSolve(right, 0)), 4);
});

it("handles holes, empty segments and restored dense sessions", () => {
  const project = view();
  const sparse = new Array<PersistedSolve>(5);
  sparse[3] = a;
  const right = [b], added = appendSolve(right, c);
  const initial = project(sparse, right);
  const second = project(sparse, added);
  check(initial, second);
  expect(second).toStrictEqual([a, b, c]);
  const dense = [a];
  const third = project(dense, added);
  check(second, third);
  const next = appendSolve(added, a);
  const fourth = project([], dense, [], next);
  check(third, fourth, 3);
  check(fourth, project([], next));
});

it("rescans reordered, replaced and removed sessions even with equal dimensions", () => {
  const project = view();
  const left = [a], middle = [b], right = [c];
  const first = project(left, middle, right);
  const next = appendSolve(middle, a);
  const reordered = project(right, next, left);
  check(first, reordered);
  const replaced = project(right, [c, b], left);
  check(reordered, replaced);
  const removed = project(right, left);
  check(replaced, removed);
  check(removed, project(left, right, next));
});

it("matches the canonical scan for insertions and deletions across repeated boundaries", () => {
  const project = view();
  for (let mask = 0; mask < 64; mask++) {
    const sample = Array.from({ length: 6 }, (_, i) => (mask >> i) & 1 ? a : b);
    const left = sample.slice(0, 2), middle = sample.slice(2, 4), end = sample.slice(4);
    const before = project(left, middle, end);
    const longer = appendSolve(left, a);
    const inserted = project(longer, middle, end);
    check(before, inserted, 2);
    const shorter = project(removeSolve(longer, 2), middle, end);
    check(inserted, shorter, 2);
    expect(changedRange(event, before, inserted, 0)).toBeUndefined();
    expect(changedRange(event, inserted, shorter, 0)?.remove).toBe(1);
  }
});

it("advances past identical rows across multiple boundaries without revisiting the prefix", () => {
  const project = view();
  const left = [b, a], middle = [a, a], right = [a, c];
  const before = project(left, middle, right);
  const after = project(appendSolve(left, a), middle, right);
  check(before, after, 2);
  expect(changedRange(event, before, after)).toStrictEqual({
    event, start: 5, remove: 0, insert: [a],
  });
});

it("keeps positions correct above the concat argument limit", () => {
  const project = view();
  const parts = Array.from({ length: 2050 }, (_, i) => [row(String(i))]);
  const before = project(...parts);
  parts[2048] = appendSolve(parts[2048], a);
  const after = project(...parts);
  check(before, after, 2049);
  expect(after[2049]).toBe(a);
  expect(after[2050]).toBe(before[2049]);
});

it("never tags a shared session edited twice as a single change", () => {
  const project = view();
  const shared = [a, b], middle = [c];
  const before = project(shared, middle, shared);
  const updated = patchSolve(shared, 0, { penalty: "+2" });
  const after = project(updated, middle, updated);
  check(before, after);
  expect(changedRange(event, before, after)?.remove).toBe(4);
});

it("retains the last complete merged parent if a later event throws", () => {
  const project = createSessionProjection();
  const left = [a], right = [c];
  const session = (rows: Rows) => ({ id: "s", solves: { [event]: rows } });
  const before = project([session(left), session(right)])[event];
  const next = appendSolve(left, b);
  const broken = { id: "bad", solves: { [event]: right, get ["4x4x4"](): Rows {
    throw Error("unavailable");
  } } };
  expect(() => project([session(next), broken])).toThrow("unavailable");
  check(before, project([session(next), session(right)])[event], 1);
});

it("bounds a batched change by both unaffected neighbors", () => {
  const project = view();
  const left = [a, b], right = [c, b, a], middle = [b];
  const before = project(left, middle, right);
  const batch = appendSolve(appendSolve(middle, c), c);
  const after = project(left, batch, right);
  expect(projectedEdges(before, after)).toEqual({ prefix: 2, suffix: 3 });
  check(before, after);
  // The appended c matches the start of the suffix. The full scan
  // consumes that reference before it starts comparing from the end.
  expect(changedRange(event, before, after)).toStrictEqual({
    event, start: 4, remove: 0, insert: [c, c],
  });
});

it("bounds membership changes without overlapping aliased outer segments", () => {
  const project = view();
  const left = [a, b], right = [c], extra = [b, a];
  const initial = project(left, right);
  const added = project(left, extra, right);
  expect(projectedEdges(initial, added)).toEqual({ prefix: 2, suffix: 1 });
  check(initial, added);
  const removed = project(left, right);
  expect(projectedEdges(added, removed)).toEqual({ prefix: 2, suffix: 1 });
  check(added, removed);
  const alias = project(left, right, right);
  expect(projectedEdges(removed, alias)).toEqual({ prefix: 3, suffix: 0 });
  check(removed, alias);
});

it("matches every ordered pair of small layouts with shared and distinct reference arrays", () => {
  const choices = [[a], [a, b], [b, a], [a, b]];
  const layouts = choices.flatMap(x => choices.flatMap(y =>
    [[x, y], ...choices.map(z => [x, y, z])]));
  for (const left of layouts) {
    for (const right of layouts) {
      const project = view();
      const before = project(...left), after = project(...right);
      const expected = changedRange(event, before, after.slice());
      expect(changedRange(event, before, after)).toStrictEqual(expected);
    }
  }
});

it("enforces the exact insertion budget after skipping large unchanged sessions", () => {
  const project = view();
  const left = Array(1200).fill(a), right = Array(1300).fill(b);
  const before = project(left, right);
  const bulk = Array(1025).fill(c);
  const after = project(left, bulk, right);
  expect(changedRange(event, before, after, 1024)).toBeUndefined();
  expect(changedRange(event, before, after, 1025)).toStrictEqual({
    event, start: 1200, remove: 0, insert: bulk,
  });
});
