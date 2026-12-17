import { computeRecordHistory, toChronological } from "../analytics/records";
import type { TimedSolve } from "../analytics/records";
import { createRecordStream } from "../analytics/recordStream";
import { canStream } from "../analytics/rollingWasm";

function sameRecordInput(a: TimedSolve, b: TimedSolve) {
  return a.id === b.id && a.localCreatedAt === b.localCreatedAt &&
    a.millis === b.millis && a.penalty === b.penalty;
}

// Session flattening may interleave timestamps. Already ordered inputs
// can be read directly, avoiding an extra N-element array per append.
function chronological(input: TimedSolve[]) {
  let last = -Infinity;
  for (const solve of input) {
    const time = solve.localCreatedAt ?? 0;
    if (!Number.isFinite(time) || time < last) return toChronological(input);
    last = time;
  }
  return input;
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

  function compute(nextEvent: string, input: TimedSolve[]) {
    const solves = chronological(input);
    if (event !== nextEvent || solves.length < 256) clear();
    if (solves.length < 256) return computeRecordHistory(solves);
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

    for (let i = start; i < solves.length; i++) {
      const { id, millis, penalty, localCreatedAt } = solves[i];
      if (!canStream(millis)) {
        clear();
        return computeRecordHistory(solves);
      }
      // Own only the fields that affect records, never the full storage objects.
      const solve = { id, millis, penalty, localCreatedAt };
      stream.push(solve);
      previous.push(solve);
    }
    return stream.snapshot();
  }

  // Release a removed event even if the next request asks only for other nodes.
  function prune(groups: Record<string, unknown[]>) {
    if (event !== undefined && !groups[event]?.length) clear();
  }

  return { compute, clear, prune };
}
