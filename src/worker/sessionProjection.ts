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

/** Only for immutable React state. Treat every returned array as read-only. */
export function createSessionProjection() {
  return (sessions: readonly PersistedSession[]): SolvesByEvent => {
    const groups: SolvesByEvent = {};
    for (const event of CUBE_DIMENSIONS) {
      groups[event] = segments(sessions, event).flat();
    }
    return groups;
  };
}
