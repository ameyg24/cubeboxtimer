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

// The committed array may still include rows logically removed by earlier
// patches. Read the end of the live sequence, including unqueried appends.
function timeAt(plan: RecordPlan, previous: TimedSolve[], index: number): number {
  if (index < 0) return -Infinity;
  const row = index < plan.prefix ? previous[index] : plan.pending[index - plan.prefix];
  return row.localCreatedAt ?? 0;
}

// Commit only after validation. The pending prefix may contain edits that
// arrived since the last query. The rest comes from the updated raw array.
function queueSuffix(
  plan: RecordPlan, next: TimedSolve[], cut: number, start: number, count: number, ordered: boolean
): boolean {
  const prefix = Math.min(plan.prefix, cut);
  const keep = cut - prefix;
  if (keep + count > MAX_PATCH_ROWS) return false;
  plan.pending.length = keep;
  for (let i = 0; i < count; i++) plan.pending.push(next[start + i]);
  plan.prefix = prefix;
  plan.ordered = ordered;
  plan.rows = next;
  return true;
}

// A removed row with the unique maximum timestamp is the last chronological
// solve regardless of its raw position. Ties need stable session order.
export function advancePlan(
  plan: RecordPlan, change: SolveChange, next: TimedSolve[], previous: TimedSolve[],
  removed?: Pick<TimedSolve, "localCreatedAt">
): boolean {
  const { pending } = plan;
  // The worker may already have resized its private array. This invariant
  // describes the prior version even when several patches precede a query.
  const length = plan.prefix + pending.length;
  if (length - change.remove + change.insert.length !== next.length) return false;
  const physicalTail = change.start + change.remove === length;
  const orderedTail = plan.ordered && physicalTail;
  let cut = length;
  if (orderedTail) {
    cut = change.start;
  } else if (change.remove) {
    if (change.remove !== 1 || !removed) return false;
    const latest = timeAt(plan, previous, length - 1);
    if ((removed.localCreatedAt ?? 0) !== latest ||
        timeAt(plan, previous, length - 2) >= latest) return false;
    cut = length - 1;
  }

  const boundary = timeAt(plan, previous, cut - 1);
  const added = change.remove
    ? orderedBatch(change, boundary, physicalTail)
    : chronologicalAppend(change, length, boundary);
  return !!added && queueSuffix(plan, next, cut, change.start, added.length, orderedTail);
}
