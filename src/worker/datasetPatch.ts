import { PROTOCOL_VERSION } from "./protocol";
import type { InitializeMessage, PatchMessage, SolveChange, SolvesByEvent, WorkerDataset } from "./protocol";

// The hook creates new flat arrays but preserves unchanged React row objects.
// Match positions, including ties and duplicates. IDs alone cannot detect edits.
export function changedRange(
  event: string, before: SolvesByEvent[string], after: SolvesByEvent[string]
): SolveChange | null {
  if (before === after) return null;
  const common = Math.min(before.length, after.length);
  let start = 0;
  while (start < common && before[start] === after[start]) start++;
  if (start === before.length && start === after.length) return null;
  let end = before.length;
  let nextEnd = after.length;
  while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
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
  for (const event of names) {
    if (!Object.prototype.hasOwnProperty.call(before.solvesByEvent, event)) return full;
    const change = changedRange(event, before.solvesByEvent[event], after.solvesByEvent[event]);
    if (change) changes.push(change);
  }
  const message: PatchMessage = {
    protocolVersion: PROTOCOL_VERSION, type: "patch",
    baseVersion: datasetVersion - 1, datasetVersion, changes,
  };
  if (before.competitions !== after.competitions) message.competitions = after.competitions;
  return message;
}
