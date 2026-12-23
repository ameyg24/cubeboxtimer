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
  return (sessions: readonly PersistedSession[]): SolvesByEvent => {
    const groups: SolvesByEvent = {};
    for (const event of CUBE_DIMENSIONS) {
      groups[event] = flatten(segments(sessions, event));
    }
    return groups;
  };
}
