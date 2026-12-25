import type { TimedSolve } from "../analytics/records";
import { canStream } from "../analytics/rollingWasm";
import { MAX_PATCH_ROWS } from "./datasetPatch";
import type { SolveChange } from "./protocol";

// A validated insertion in flattened session order can be an append in
// chronological order. Equal times preserve the original input order, so
// only accept a tie with the old maximum at the physical end of the array.
export function chronologicalAppend(
  change: SolveChange, length: number, latest: number
): TimedSolve[] | null {
  if (change.remove !== 0) return null;
  return orderedBatch(change, latest, change.start === length);
}

function orderedBatch(change: SolveChange, latest: number, allowTie: boolean) {
  const added = change.insert as TimedSolve[];
  let last = latest;
  for (let i = 0; i < added.length; ++i) {
    const solve = added[i];
    const time = solve.localCreatedAt ?? 0;
    if (!Number.isFinite(time) || !canStream(solve.millis) || time < last) return null;
    if (i === 0 && time === latest && !allowTie) return null;
    last = time;
  }
  return added;
}

// Before a query the chronological input is exactly the committed prefix
// followed by the pending rows. Raw session order may differ from both.
export interface RecordPlan {
  rows: TimedSolve[];
  ordered: boolean;
  prefix: number;
  pending: TimedSolve[];
}

// For an ordered suffix replacement the raw offset is also a chronological
// offset. Keep any queued rows before it, then validate only the new suffix.
// Never use a raw removal offset after a session-order inversion.
export function advancePlan(
  plan: RecordPlan, change: SolveChange, next: TimedSolve[], previous: TimedSolve[]
): boolean {
  const { pending } = plan;
  // The worker may already have resized its private array. This invariant
  // describes the prior version even when several patches precede a query.
  const length = plan.prefix + pending.length;
  if (length - change.remove + change.insert.length !== next.length) return false;
  const tail = plan.ordered && change.start + change.remove === length;
  const prefix = tail ? Math.min(plan.prefix, change.start) : plan.prefix;
  const keep = tail ? change.start - prefix : pending.length;
  if (keep + change.insert.length > MAX_PATCH_ROWS) return false;

  const last = pending[keep - 1] ?? previous[prefix - 1];
  const latest = last ? last.localCreatedAt ?? 0 : -Infinity;
  const added = tail
    ? orderedBatch(change, latest, true)
    : chronologicalAppend(change, length, latest);
  if (!added) return false;

  pending.length = keep;
  for (const solve of added) pending.push(solve);
  plan.prefix = prefix;
  plan.ordered = tail;
  plan.rows = next;
  return true;
}
