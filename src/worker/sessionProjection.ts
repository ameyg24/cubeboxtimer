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

function flatten(parts: Rows[]): Rows {
  // includes visits holes as undefined. Preserve flatMap's hole skipping
  // for sparse imports, including those with explicit undefined entries.
  if (parts.some(rows => (rows as readonly unknown[]).includes(undefined))) return parts.flat();
  if (parts.length === 1) return parts[0];
  // Spread session arrays only, never solve rows. Bound argument count.
  return parts.length <= 1024 ? ([] as Rows).concat(...parts) : parts.flat();
}

/** Only for immutable React state. Treat every returned array as read-only. */
export function createSessionProjection() {
  // One entry per event, scoped to a single hook. Do not retain prior
  // users or versions. A discarded React render can only cause a miss.
  const cache = new Map<string, { parts: Rows[]; rows: Rows }>();
  return (sessions: readonly PersistedSession[]): SolvesByEvent => {
    const groups: SolvesByEvent = {};
    for (const event of CUBE_DIMENSIONS) {
      const parts = segments(sessions, event);
      const last = cache.get(event);
      if (last && last.parts.length === parts.length &&
          parts.every((rows, i) => rows === last.parts[i])) {
        groups[event] = last.rows;
      } else {
        const rows = flatten(parts);
        cache.set(event, { parts, rows });
        groups[event] = rows;
      }
    }
    return groups;
  };
}
