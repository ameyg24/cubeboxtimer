import { directEditIndex, isDenseSession } from "../storage/solveEdits";
import { CUBE_DIMENSIONS } from "../storage/types";
import type { PersistedSession, PersistedSolve, SolvesByEvent } from "../storage/types";

type Rows = PersistedSolve[];

// Preserve session order, including repeated rows and timestamps. A session
// without this event contributes no positions to the flattened snapshot.
function segments(sessions: readonly PersistedSession[], event: string) {
  const parts: Rows[] = [];
  sessions.forEach(session => {
    const rows = session.solves?.[event];
    if (Array.isArray(rows) && rows.length) parts.push(rows);
  });
  return parts;
}

// Only dense multi-session projections own these tokens. A child holds
// its parent's opaque token, never the old array or its edit history.
type Edges = { readonly prefix: number; readonly suffix: number };
type Merge = { token: object; parent?: object; edges?: Edges };
const merges = new WeakMap<Rows, Merge>();

function singleEdit(index: number, before: Rows, after: Rows): Edges {
  // Replacements consume one row in both arrays. Inserts and deletes
  // consume no rows in the shorter one.
  const common = Math.min(before.length, after.length);
  const replaced = before.length === after.length ? 1 : 0;
  return { prefix: index, suffix: common - index - replaced };
}

// Skip complete shared segments on either side, even after a batch or
// session insertion. The two walks must never count a segment twice.
function sharedEdges(last: Rows[], parts: Rows[]): Edges {
  const common = Math.min(last.length, parts.length);
  let first = 0, prefix = 0, suffix = 0;
  while (first < common && last[first] === parts[first]) {
    prefix += parts[first].length;
    first++;
  }
  let a = last.length - 1, b = parts.length - 1;
  while (a >= first && b >= first && last[a] === parts[b]) {
    suffix += last[a].length;
    a--;
    b--;
  }
  // Exactly one remaining segment on each side may have a tracked edit.
  if (first === a && first === b) {
    const before = last[first], after = parts[first];
    const index = directEditIndex(before, after);
    if (index !== undefined) {
      const local = singleEdit(index, before, after);
      prefix += local.prefix;
      suffix += local.suffix;
    }
  }
  return { prefix, suffix };
}

export function projectedEdges(before: Rows, after: Rows): Edges | undefined {
  const merge = merges.get(after);
  if (merge) return merge.parent === merges.get(before)?.token ? merge.edges : undefined;
  const index = directEditIndex(before, after);
  return index === undefined ? undefined : singleEdit(index, before, after);
}

function flatten(parts: Rows[], last?: Rows[], before?: Rows): Rows {
  if (parts.length === 0) return [];
  if (parts.some(rows => !isDenseSession(rows))) return parts.flat();
  if (parts.length === 1) return parts[0];
  // Spread session arrays only, never solve rows. Bound argument count.
  const rows = parts.length <= 1024 ? ([] as Rows).concat(...parts) : parts.flat();
  const merge: Merge = { token: {} };
  const parent = before && merges.get(before);
  if (parent && last) {
    merge.parent = parent.token;
    merge.edges = sharedEdges(last, parts);
  }
  merges.set(rows, merge);
  return rows;
}

/** Only for immutable React state. Treat every returned array as read-only. */
export function createSessionProjection() {
  // One entry per event, scoped to a single hook. Do not retain prior
  // users or versions. A discarded React render can only cause a miss.
  let previous: { inputs: Record<string, Rows[]>; groups: SolvesByEvent } | undefined;
  return (sessions: readonly PersistedSession[]): SolvesByEvent => {
    const groups: SolvesByEvent = {};
    const inputs: Record<string, Rows[]> = {};
    let changed = false;
    for (const event of CUBE_DIMENSIONS) {
      const parts = segments(sessions, event);
      inputs[event] = parts;
      const last = previous?.inputs[event];
      if (previous && last && last.length === parts.length &&
          parts.every((rows, i) => rows === last[i])) {
        groups[event] = previous.groups[event];
      } else {
        changed = true;
        groups[event] = flatten(parts, last, previous?.groups[event]);
      }
    }
    if (previous && !changed) return previous.groups;
    previous = { inputs, groups };
    return groups;
  };
}
