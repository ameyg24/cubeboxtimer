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

const edits = new WeakMap<Rows, { parent: object; index: number }>();

// Only constructors in this module can attest a single edit. No metadata
// is serialized, and an unrelated or skipped snapshot misses by identity.
function edited(rows: Rows, next: Rows, index: number): Rows {
  const parent = dense.get(rows);
  if (parent) {
    dense.set(next, {});
    edits.set(next, { parent, index });
  }
  return next;
}

export function directEditIndex(before: Rows, after: Rows): number | undefined {
  const edit = edits.get(after);
  return edit && edit.parent === dense.get(before) ? edit.index : undefined;
}

export function appendSolve(rows: Rows, solve: PersistedSolve): Rows {
  if (solve === undefined || !isDenseSession(rows)) return [...rows, solve];
  return edited(rows, rows.concat([solve]), rows.length);
}

function editable(rows: Rows, index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < rows.length && isDenseSession(rows);
}

export function patchSolve(rows: Rows, index: number, patch: Partial<PersistedSolve>): Rows {
  if (!editable(rows, index)) {
    return rows.map((solve, i) => i === index ? { ...solve, ...patch } : solve);
  }
  const next = rows.slice();
  next[index] = { ...rows[index], ...patch };
  return edited(rows, next, index);
}

export function removeSolve(rows: Rows, index: number): Rows {
  if (!editable(rows, index)) return rows.filter((_, i) => i !== index);
  if (index === rows.length - 1) return edited(rows, rows.slice(0, index), index);
  const next = rows.slice();
  next.splice(index, 1);
  return edited(rows, next, index);
}
