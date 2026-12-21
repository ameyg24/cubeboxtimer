import { computeRecordHistory, toChronological } from "../analytics/records";
import type { TimedSolve } from "../analytics/records";
import { createRecordStream } from "../analytics/recordStream";
import { canStream } from "../analytics/rollingWasm";

function sameRecordInput(a: TimedSolve, b: TimedSolve) {
  return a.id === b.id && a.localCreatedAt === b.localCreatedAt &&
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

  function clear() {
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

  function compute(nextEvent: string, input: TimedSolve[]) {
    const { solves, supported } = inspect(input);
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

    return replay(stream, solves, start);
  }

  // Release a removed event even if the next request asks only for other nodes.
  function prune(groups: Record<string, unknown[]>) {
    if (event !== undefined && !groups[event]?.length) clear();
  }

  return { compute, clear, prune };
}
