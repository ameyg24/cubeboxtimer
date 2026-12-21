import { computeRecordHistory, toChronological } from "../analytics/records";
import type { TimedSolve } from "../analytics/records";
import { createRecordStream } from "../analytics/recordStream";
import { canStream } from "../analytics/rollingWasm";
import type { SolveChange, SolvesByEvent } from "./protocol";
import { MAX_PATCH_ROWS } from "./datasetPatch";
import { chronologicalAppend } from "./recordPatch";

function sameRecordInput(a: TimedSolve, b: TimedSolve) {
  return a.id === b.id && Object.is(a.localCreatedAt, b.localCreatedAt) &&
    a.millis === b.millis && a.penalty === b.penalty;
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
  return { solves: finite && ordered ? input : toChronological(input), supported, finite };
}

// Keep a single event per worker. Full dataset replacement requires exact
// comparison: neither a version increment nor the last ID proves an append.
export function createRecordCache() {
  let stream: ReturnType<typeof createRecordStream> = null;
  let previous: TimedSolve[] = [];
  let event: string | undefined;

  // Only the worker owns immutable, structured-cloned snapshots. Bind
  // pending appends to the exact array produced by the last accepted update.
  let tracked: { rows: TimedSolve[]; pending: TimedSolve[] } | null = null;

  function clear() {
    tracked = null;
    previous = [];
    stream = null;
    event = undefined;
  }

  function replay(active: NonNullable<typeof stream>, solves: TimedSolve[], start: number) {
    for (let i = start; i < solves.length; i++) {
      const { id, millis, penalty, localCreatedAt } = solves[i];
      // Own only the fields that affect records, never the full storage objects.
      const solve = { id, millis, penalty, localCreatedAt };
      active.push(solve);
      previous.push(solve);
    }
    return active.snapshot();
  }

  function compute(nextEvent: string, input: TimedSolve[], owned = false) {
    if (owned && tracked?.rows === input && stream && event === nextEvent &&
        previous.length + tracked.pending.length === input.length) {
      const result = replay(stream, tracked.pending, 0);
      tracked.pending.length = 0;
      return result;
    }
    tracked = null;
    const { solves, supported, finite } = inspect(input);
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
    if (start < previous.length) {
      previous.length = start;
      stream.rewind(previous);
    }

    const result = replay(stream, solves, start);
    if (owned && finite) tracked = { rows: input, pending: [] };
    return result;
  }

  // Called only after an entire dataset update succeeds. An edit or
  // snapshot invalidates all queued work until the next exact comparison.
  function update(groups: SolvesByEvent, changes?: SolveChange[]) {
    if (event === undefined) return;
    if (!groups[event]?.length) return clear();
    if (!changes) {
      tracked = null;
      return;
    }
    if (!tracked) return;
    const change = changes.find(c => c.event === event);
    if (!change) return;
    const { rows, pending } = tracked;
    // Review flags and notes can change on either committed or queued
    // solves. Compare raw positions before interpreting chronological order.
    if (change.remove === change.insert.length &&
        change.insert.every((row, i) => sameRecordInput(rows[change.start + i], row as TimedSolve))) {
      tracked.rows = groups[event] as TimedSolve[];
      return;
    }
    // Bound work retained when multiple updates arrive between queries.
    if (pending.length + change.insert.length > MAX_PATCH_ROWS) {
      tracked = null;
      return;
    }
    const last = pending[pending.length - 1] ?? previous[previous.length - 1];
    const added = chronologicalAppend(change, rows.length, last.localCreatedAt ?? 0);
    if (!added) {
      tracked = null;
      return;
    }
    for (const solve of added) pending.push(solve);
    tracked.rows = groups[event] as TimedSolve[];
  }

  return {
    compute: (key: string, input: TimedSolve[]) => compute(key, input),
    computeOwned: (key: string, input: TimedSolve[]) => compute(key, input, true),
    clear,
    update,
  };
}
