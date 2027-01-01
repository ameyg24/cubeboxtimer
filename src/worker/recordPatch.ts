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

// Stable sorting preserves physical order inside a timestamp tie. Count
// the old neighbors on both sides of the splice, excluding the new rows.
function tieNeighbors(change: SolveChange, next: TimedSolve[], time: number) {
  const { start, remove, insert } = change;
  let left = 0, right = 0;
  while (left < start && (next[start - left - 1].localCreatedAt ?? 0) === time) {
    if (++left + remove > MAX_PATCH_ROWS) return null;
  }
  const end = start + insert.length;
  while (end + right < next.length && (next[end + right].localCreatedAt ?? 0) === time) {
    if (++right + left + remove > MAX_PATCH_ROWS) return null;
  }
  return { left, right };
}

// The chronological boundary must account for every row at the maximum.
function advanceTied(
  plan: RecordPlan, change: SolveChange, next: TimedSolve[], previous: TimedSolve[],
  length: number, latest: number
): boolean {
  const neighbors = tieNeighbors(change, next, latest);
  if (!neighbors) return false;
  const { left, right } = neighbors;
  const { start, remove, insert } = change;
  const first = length - left - remove - right;
  if (first === length || timeAt(plan, previous, first) !== latest ||
      timeAt(plan, previous, first - 1) >= latest) return false;

  // Keep earlier tied solves and replay the replacement plus the ties
  // following it. Their exact order matters even when IDs are identical.
  if (!orderedBatch(change, latest, true)) return false;
  if (right && insert.length && (insert[insert.length - 1].localCreatedAt ?? 0) > latest) return false;
  return queueSuffix(plan, next, first + left, start, insert.length + right, false);
}

// Binary search the requested range of the logical history.
// The committed array can still contain obsolete rows past plan.prefix.
function chronologicalIndex(
  plan: RecordPlan, previous: TimedSolve[], length: number, time: number,
  change: SolveChange, next: TimedSolve[], low: number
) {
  let high = length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (timeAt(plan, previous, mid) < time) low = mid + 1;
    else high = mid;
  }
  // A group starting outside the search range has no proven first row.
  if (low === length || timeAt(plan, previous, low) !== time ||
      timeAt(plan, previous, low - 1) === time) return -1;
  if (low + 1 === length || timeAt(plan, previous, low + 1) !== time) return low;

  // A single displaced row plus its physical neighbors must cover the
  // entire chronological group. A gap would make the stable rank ambiguous.
  const neighbors = tieNeighbors(change, next, time);
  if (!neighbors) return -1;
  const end = low + neighbors.left + 1 + neighbors.right;
  if (end >= length || timeAt(plan, previous, end - 1) !== time ||
      timeAt(plan, previous, end) <= time) return -1;
  return low + neighbors.left;
}

function advanceRecent(
  plan: RecordPlan, change: SolveChange, next: TimedSolve[], previous: TimedSolve[],
  length: number, time: number
): boolean {
  // Only a deletion or a replacement preserving chronological position.
  const replacement = change.insert[0] as TimedSolve | undefined;
  if (change.insert.length > 1 || !Number.isFinite(time) ||
      (replacement && ((replacement.localCreatedAt ?? 0) !== time || !canStream(replacement.millis)))) {
    return false;
  }
  if (plan.rows !== next && (plan.rows[change.start].localCreatedAt ?? 0) !== time) return false;
  // In ordered histories physical positions are already chronological.
  // They disambiguate equal timestamps without a search.
  if (plan.ordered) {
    const cut = change.start;
    if (length - cut > MAX_PATCH_ROWS || timeAt(plan, previous, cut) !== time) return false;
    return queueSuffix(plan, next, cut, cut, next.length - cut, true);
  }
  const index = chronologicalIndex(plan, previous, length, time, change, next,
    Math.max(0, length - MAX_PATCH_ROWS));
  if (index < 0) return false;

  // Retain chronological order even if the session array is interleaved.
  if (index >= plan.prefix) {
    const offset = index - plan.prefix;
    if (replacement) plan.pending[offset] = replacement;
    else plan.pending.splice(offset, 1);
  } else {
    // Move the pending rows once to make room for the surviving committed
    // suffix. The search window bounds the resulting queue to MAX_PATCH_ROWS.
    const pending = plan.pending;
    const retained = plan.prefix - index - 1;
    const gap = retained + change.insert.length;
    const oldLength = pending.length;
    pending.length += gap;
    if (oldLength && gap) pending.copyWithin(gap, 0, oldLength);
    if (replacement) pending[0] = replacement;
    for (let i = 0; i < retained; i++) pending[change.insert.length + i] = previous[index + 1 + i];
    plan.prefix = index;
  }
  plan.rows = next;
  return true;
}

export function advancePlan(
  plan: RecordPlan, change: SolveChange, next: TimedSolve[], previous: TimedSolve[],
  removed?: Pick<TimedSolve, "localCreatedAt">
): boolean {
  const { pending } = plan;
  // The worker may already have resized its private array. This invariant
  // describes the prior version even when several patches precede a query.
  const length = plan.prefix + pending.length;
  if (change.insert.length > MAX_PATCH_ROWS) return false;
  if (length - change.remove + change.insert.length !== next.length) return false;
  const physicalTail = change.start + change.remove === length;
  const orderedTail = plan.ordered && physicalTail;
  let cut = length;
  if (orderedTail) {
    cut = change.start;
  } else if (change.remove) {
    if (change.remove !== 1 || !removed) return false;
    const latest = timeAt(plan, previous, length - 1);
    const time = removed.localCreatedAt ?? 0;
    if (time !== latest) return advanceRecent(plan, change, next, previous, length, time);
    if (timeAt(plan, previous, length - 2) === latest) {
      return advanceTied(plan, change, next, previous, length, latest);
    }
    cut = length - 1;
  }

  const boundary = timeAt(plan, previous, cut - 1);
  if (!change.remove && !physicalTail && change.insert.length &&
      (change.insert[0].localCreatedAt ?? 0) === boundary) {
    return advanceTied(plan, change, next, previous, length, boundary);
  }
  const added = change.remove
    ? orderedBatch(change, boundary, physicalTail)
    : chronologicalAppend(change, length, boundary);
  return !!added && queueSuffix(plan, next, cut, change.start, added.length, orderedTail);
}

// Only an isolated edit to a committed stream can skip the pending queue.
// The caller has already tried the cheaper recent suffix path.
export function historicalIndex(
  plan: RecordPlan, change: SolveChange, next: TimedSolve[], previous: TimedSolve[],
  removed?: Pick<TimedSolve, "localCreatedAt">
): number {
  const length = previous.length;
  if (length <= MAX_PATCH_ROWS || plan.prefix !== length || plan.pending.length ||
      !removed || change.remove !== 1 || change.insert.length > 1 ||
      next.length !== length - 1 + change.insert.length) return -1;
  const time = removed.localCreatedAt ?? 0;
  const row = change.insert[0] as TimedSolve | undefined;
  if (!Number.isFinite(time) || (row && ((row.localCreatedAt ?? 0) !== time || !canStream(row.millis)))) {
    return -1;
  }
  if (plan.rows !== next && (plan.rows[change.start].localCreatedAt ?? 0) !== time) return -1;
  const index = plan.ordered ? change.start : chronologicalIndex(plan, previous, length, time, change, next, 0);
  if (index < 0 || length - index <= MAX_PATCH_ROWS || timeAt(plan, previous, index) !== time) return -1;
  return index;
}
