import { projectedEditIndex } from "./sessionProjection";
import { PROTOCOL_VERSION } from "./protocol";
import type { InitializeMessage, PatchMessage, SolveChange, SolvesByEvent, WorkerDataset } from "./protocol";

export const MAX_PATCH_ROWS = 1024;

// The hook creates new flat arrays but preserves unchanged React row objects.
// Match positions, including ties and duplicates. IDs alone cannot detect edits.
export function changedRange(
  event: string, before: SolvesByEvent[string], after: SolvesByEvent[string], budget = Infinity
): SolveChange | null | undefined {
  if (before === after) return null;
  const common = Math.min(before.length, after.length);
  let index = projectedEditIndex(before, after);
  if (index !== undefined) {
    // The prefix before this single edit is proven equal. A repeated
    // reference can extend it across the next session. Walk just that run
    // to emit the same position as a full prefix scan.
    while (index < common && before[index] === after[index]) index++;
    const remove = before.length >= after.length ? 1 : 0;
    const count = after.length >= before.length ? 1 : 0;
    if (count > budget) return undefined;
    return { event, start: index, remove, insert: count ? [after[index]] : [] };
  }
  let start = 0;
  while (start < common && before[start] === after[start]) start++;
  if (start === before.length && start === after.length) return null;
  let end = before.length;
  let nextEnd = after.length;
  while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  // Avoid slicing a bulk import just to decide to send a full snapshot.
  if (nextEnd - start > budget) return undefined;
  return { event, start, remove: end - start, insert: after.slice(start, nextEnd) };
}

/** Only pass a previous dataset if both snapshots are immutable. */
export function datasetMessage(
  before: WorkerDataset | null, after: WorkerDataset, datasetVersion: number
): InitializeMessage | PatchMessage {
  const full: InitializeMessage = {
    type: "initialize", protocolVersion: PROTOCOL_VERSION, datasetVersion,
    solvesByEvent: after.solvesByEvent, competitions: after.competitions,
  };
  if (!before) return full;

  const names = Object.keys(after.solvesByEvent);
  if (names.length !== Object.keys(before.solvesByEvent).length) return full;
  const changes: SolveChange[] = [];
  let budget = MAX_PATCH_ROWS;
  for (const event of names) {
    if (!Object.prototype.hasOwnProperty.call(before.solvesByEvent, event)) return full;
    const change = changedRange(event, before.solvesByEvent[event], after.solvesByEvent[event], budget);
    if (change === undefined) return full;
    if (change) {
      changes.push(change);
      budget -= change.insert.length;
    }
  }
  const message: PatchMessage = {
    protocolVersion: PROTOCOL_VERSION, type: "patch",
    baseVersion: datasetVersion - 1, datasetVersion, changes,
  };
  if (before.competitions !== after.competitions) message.competitions = after.competitions;
  return message;
}

function checkedRows(groups: SolvesByEvent, { event, start, remove }: SolveChange) {
  const rows = groups[event];
  if (!Object.prototype.hasOwnProperty.call(groups, event) ||
      !Array.isArray(rows) || start > rows.length || remove > rows.length - start) {
    throw new Error("patch outside existing event range");
  }
  return rows;
}

/** Apply atomically. Never mutate the input snapshot or spread a large insert into call arguments. */
export function applyPatch(dataset: WorkerDataset, version: number, message: PatchMessage): WorkerDataset {
  if (version !== message.baseVersion) throw new Error("patch base version mismatch");
  const solvesByEvent = { ...dataset.solvesByEvent };
  for (const change of message.changes) {
    const { event, start, remove, insert } = change;
    const rows = checkedRows(solvesByEvent, change);
    const end = start + remove;
    if (start === rows.length) {
      solvesByEvent[event] = rows.concat(insert);
    } else if (end === rows.length && !insert.length) {
      solvesByEvent[event] = rows.slice(0, start);
    } else {
      solvesByEvent[event] = rows.slice(0, start).concat(insert, rows.slice(end));
    }
  }
  return { solvesByEvent, competitions: message.competitions ?? dataset.competitions };
}

interface WorkerPatchResult {
  dataset: WorkerDataset;
  /** Previous rows for a single in-place edit, used only during cache update. */
  displaced?: SolvesByEvent[string];
}

/**
 * One patcher per worker snapshot. Only pass protocol-validated messages.
 * A successful call consumes the previous dataset. The worker never shares
 * its private arrays with senders or keeps old versions of its dataset.
 */
export function createWorkerPatcher() {
  const owned = new WeakSet<SolvesByEvent[string]>();
  return (dataset: WorkerDataset, version: number, message: PatchMessage): WorkerPatchResult => {
    if (version !== message.baseVersion) throw new Error("patch base version mismatch");
    const change = message.changes.length === 1 ? message.changes[0] : undefined;
    if (change && change.insert.length <= MAX_PATCH_ROWS && change.remove <= MAX_PATCH_ROWS) {
      const rows = checkedRows(dataset.solvesByEvent, change);
      if (owned.has(rows)) {
        if (rows.length - change.remove + change.insert.length > 0xffffffff) {
          throw new RangeError("patch exceeds maximum array length");
        }
        const next = {
          solvesByEvent: dataset.solvesByEvent,
          competitions: message.competitions ?? dataset.competitions,
        };
        // Avoid allocating the splice return array for tail-only edits.
        if (change.start === rows.length) {
          rows.push(...change.insert);
          return { dataset: next };
        }
        if (change.start + change.remove === rows.length && !change.insert.length) {
          rows.length = change.start;
          return { dataset: next };
        }
        const displaced = rows.splice(change.start, change.remove, ...change.insert);
        return { dataset: next, displaced };
      }
    }

    // The first edit detaches the group even if two input keys alias.
    // Multi-event updates stage every change before publishing anything.
    // Large removals avoid materializing the deleted range with splice.
    const next = applyPatch(dataset, version, message);
    for (const { event } of message.changes) owned.add(next.solvesByEvent[event]);
    return { dataset: next };
  };
}
