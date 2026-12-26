import { expect, it } from "vitest";
import type { PersistedSolve } from "../types";
import { appendSolve, directEditIndex, isDenseSession, patchSolve, removeSolve } from "../solveEdits";

const row = (id: string): PersistedSolve => ({ id, cubeDimension: "3x3x3", millis: 12000 });

it("recognizes only the exact parent even across branches with identical rows", () => {
  const base = [row("0")];
  Object.freeze(base);
  const a = appendSolve(base, base[0]);
  const b = appendSolve(base, base[0]);
  const c = appendSolve(a, row("1"));
  expect(directEditIndex(base, a)).toBe(1);
  expect(directEditIndex(a, c)).toBe(2);
  expect(directEditIndex(b, c)).toBeUndefined();
  expect(directEditIndex(base, c)).toBeUndefined();
  expect(directEditIndex(base, structuredClone(a))).toBeUndefined();
  expect(base).toHaveLength(1);
  expect(a[1]).toBe(base[0]);
  expect(Object.getOwnPropertyNames(a)).toEqual(["0", "1", "length"]);
});

it("keeps holes and explicit undefined compatible with spread, map and filter", () => {
  const rows = new Array<PersistedSolve>(4);
  rows[1] = row("a");
  rows[2] = undefined as unknown as PersistedSolve;
  const b = row("b");
  const appended = appendSolve(rows, b);
  const patched = patchSolve(rows, 0, b);
  const removed = removeSolve(rows, 1);
  expect(isDenseSession(rows)).toBe(false);
  expect(appended).toStrictEqual([...rows, b]);
  expect(patched).toStrictEqual(rows);
  expect(removed).toStrictEqual(rows.filter((_, i) => i !== 1));
  for (const next of [appended, patched, removed]) {
    expect(directEditIndex(rows, next)).toBeUndefined();
  }
});

it.each([-1, 0.5, 2, NaN, Infinity])("never marks an invalid position %s", index => {
  const rows = [row("a"), row("b")];
  for (const next of [patchSolve(rows, index, { penalty: "DNF" }), removeSolve(rows, index)]) {
    expect(next).toStrictEqual(rows);
    expect(directEditIndex(rows, next)).toBeUndefined();
  }
});

it("preserves unknown fields, row sharing and immutable parents on edits and undo", () => {
  const rows = [row("a"), { ...row("b"), note: "keep" }, row("c")];
  rows.forEach(Object.freeze);
  Object.freeze(rows);
  const patched = patchSolve(rows, 1, { penalty: "+2" });
  expect(patched[1]).toStrictEqual({ ...rows[1], penalty: "+2" });
  expect(patched[0]).toBe(rows[0]);
  expect(patched[2]).toBe(rows[2]);
  expect(directEditIndex(rows, patched)).toBe(1);
  for (const i of [0, 1, 2]) {
    const removed = removeSolve(patched, i);
    expect(removed).toStrictEqual(patched.filter((_, j) => i !== j));
    expect(directEditIndex(patched, removed)).toBe(i);
  }
});
