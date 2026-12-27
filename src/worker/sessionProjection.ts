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
type Merge = { token: object; edit?: { parent: object; index: number } };
const merges = new WeakMap<Rows, Merge>();

function translatedIndex(last: Rows[], parts: Rows[]): number | undefined {
  if (last.length !== parts.length) return undefined;
  let offset = 0;
  let index: number | undefined;
  for (let i = 0; i < parts.length; i++) {
    if (last[i] !== parts[i]) {
      if (index !== undefined) return undefined;
      const local = directEditIndex(last[i], parts[i]);
      if (local === undefined) return undefined;
      index = offset + local;
    }
    offset += last[i].length;
  }
  return index;
}

export function projectedEditIndex(before: Rows, after: Rows): number | undefined {
  const edit = merges.get(after)?.edit;
  if (!edit) return directEditIndex(before, after);
  return edit.parent === merges.get(before)?.token ? edit.index : undefined;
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
    const index = translatedIndex(last, parts);
    if (index !== undefined) merge.edit = { parent: parent.token, index };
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
