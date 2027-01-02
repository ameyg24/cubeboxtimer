import { computeRecordHistory, toChronological } from "../analytics/records";
import type { RecordHistoryResult, TimedSolve } from "../analytics/records";
import { createRecordStream } from "../analytics/recordStream";
import { canStream } from "../analytics/rollingWasm";
import type { SolveChange, SolvesByEvent } from "./protocol";
import { advancePlan, historicalIndex, type RecordPlan } from "./recordPatch";

function sameRecordInput(a: TimedSolve, b: TimedSolve) {
  return a.id === b.id && Object.is(a.localCreatedAt, b.localCreatedAt) &&
    a.millis === b.millis && a.penalty === b.penalty;
}

// Copy only the fields used by the stream. Stored solves may carry large metadata.
function recordInput({ id, millis, penalty, localCreatedAt }: TimedSolve): TimedSolve {
  return { id, millis, penalty, localCreatedAt };
}

// At 160 newer solves the measured savings cover a bounded comparison
// of queued rows. See npm run benchmark:record-crossover.
const REPAIR_DISTANCE = 160;

interface RecordEdit {
  index: number;
  row?: TimedSolve;
}

// Multiple patches can precede a query. Only use single-edit repair if
// every follower agrees with the committed history, including tie order.
function queuedEdit(plan: RecordPlan, previous: TimedSolve[]): RecordEdit | undefined {
  const { prefix, pending } = plan;
  const distance = previous.length - prefix - 1;
  if (distance < REPAIR_DISTANCE) return;
  const inserted = pending.length - distance;
  if (inserted !== 0 && inserted !== 1) return;
  for (let i = 0; i < distance; i++) {
    const old = previous[prefix + 1 + i];
    const next = pending[inserted + i];
    if (old !== next && !sameRecordInput(old, next)) return;
  }
  return { index: prefix, row: inserted ? recordInput(pending[0]) : undefined };
}

// Session flattening may interleave timestamps. Check order and integer
// eligibility in a single pass before touching any mutable C++ state.
function inspect(input: TimedSolve[]) {
  let last = -Infinity;
  let ordered = true;
  let finite = true;
  let supported = true;
  for (const solve of input) {
    const time = solve.localCreatedAt ?? 0;
    if (!Number.isFinite(time)) finite = false;
    if (time < last) ordered = false;
    if (!canStream(solve.millis)) supported = false;
    last = time;
  }
  return { solves: finite && ordered ? input : toChronological(input), supported, finite, ordered };
}

// Keep a single event per worker. Full dataset replacement requires exact
// comparison: neither a version increment nor the last ID proves an append.
export function createRecordCache() {
  let stream: ReturnType<typeof createRecordStream> = null;
  let previous: TimedSolve[] = [];
  let event: string | undefined;

  // Owned arrays may change only through accepted worker patches. The
  // update hook must run before any subsequent query, even on array reuse.
  type Tracked = RecordPlan & { historical?: RecordEdit };
  let tracked: Tracked | null = null;

  function clear() {
    tracked = null;
    previous = [];
    stream = null;
    event = undefined;
  }

  function replay(active: NonNullable<typeof stream>, prefix: number, solves: TimedSolve[], start: number) {
    if (prefix < previous.length) {
      previous.length = prefix;
      active.rewind(previous);
    }
    for (let i = start; i < solves.length; i++) {
      const solve = recordInput(solves[i]);
      active.push(solve);
      previous.push(solve);
    }
    return active.snapshot();
  }

  function compute(nextEvent: string, input: TimedSolve[], owned = false) {
    if (owned && tracked?.rows === input && stream && event === nextEvent &&
        tracked.prefix + tracked.pending.length === input.length) {
      const edit = tracked.historical ?? queuedEdit(tracked, previous);
      let result: RecordHistoryResult;
      if (edit) {
        if (edit.row) previous[edit.index] = edit.row;
        else previous.splice(edit.index, 1);
        stream.repair(previous, edit.index);
        tracked.historical = undefined;
        result = stream.snapshot();
      } else {
        result = replay(stream, tracked.prefix, tracked.pending, 0);
      }
      tracked.prefix = input.length;
      tracked.pending.length = 0;
      return result;
    }
    tracked = null;
    const { solves, supported, finite, ordered } = inspect(input);
    if (event !== nextEvent) clear();
    if (solves.length < 256 || !supported) {
      clear();
      return computeRecordHistory(solves);
    }
    stream ??= createRecordStream();
    if (!stream) return computeRecordHistory(solves);
    event = nextEvent;

    let start = 0;
    while (start < previous.length && start < solves.length &&
           sameRecordInput(previous[start], solves[start])) start++;
    const result = replay(stream, start, solves, start);
    if (owned && finite) tracked = { rows: input, ordered, prefix: input.length, pending: [] };
    return result;
  }

  // Called only after an entire dataset update succeeds. A snapshot or
  // unproven change requires an exact comparison at the next query.
  function update(groups: SolvesByEvent, changes?: SolveChange[], displaced?: SolvesByEvent[string]) {
    if (event === undefined) return;
    if (!groups[event]?.length) return clear();
    if (!changes || groups[event].length < 256) {
      tracked = null;
      return;
    }
    if (!tracked) return;
    const change = changes.find(c => c.event === event);
    if (!change) return;
    const next = groups[event] as TimedSolve[];
    // In-place replacement has already overwritten the old positions.
    // Compare the displaced rows, never the new input against itself.
    const reused = tracked.rows === next;
    const before = reused ? displaced : tracked.rows;
    const offset = reused ? 0 : change.start;
    if (change.remove === change.insert.length) {
      if (before && change.insert.every((row, i) =>
        sameRecordInput(before[offset + i] as TimedSolve, row as TimedSolve))) {
        tracked.rows = next;
        return;
      }
    }
    // Never take evidence from the new row. Tail truncation may supply no
    // displaced data, in which case an unordered removal falls back safely.
    const removed = change.remove === 1 ? before?.[offset] : undefined;
    // A second structural edit invalidates an unqueried historical change.
    // The old stream is still intact for exact comparison on the next query.
    if (!tracked.historical) {
      if (advancePlan(tracked, change, next, previous, removed)) return;
      const index = historicalIndex(tracked, change, next, previous, removed);
      if (index >= 0) {
        const row = change.insert[0] as TimedSolve | undefined;
        tracked.historical = { index, row: row && recordInput(row) };
        tracked.rows = next;
        tracked.prefix = next.length;
        return;
      }
    }
    tracked = null;
  }

  return {
    compute: (key: string, input: TimedSolve[]) => compute(key, input),
    computeOwned: (key: string, input: TimedSolve[]) => compute(key, input, true),
    clear,
    update,
  };
}
