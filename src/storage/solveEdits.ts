import type { PersistedSolve } from "./types";

type Rows = PersistedSolve[];

// For immutable session arrays only. A token never points back to its
// array or to an earlier token, so a live view cannot pin old histories.
const dense = new WeakMap<Rows, object>();

export function isDenseSession(rows: Rows): boolean {
  if (dense.has(rows)) return true;
  // includes visits holes as undefined. Imports with either need flat().
  if ((rows as readonly unknown[]).includes(undefined)) return false;
  dense.set(rows, {});
  return true;
}
