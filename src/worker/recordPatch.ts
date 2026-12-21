import type { TimedSolve } from "../analytics/records";
import { canStream } from "../analytics/rollingWasm";
import type { SolveChange } from "./protocol";

// A validated insertion in flattened session order can be an append in
// chronological order. Equal times preserve the original input order, so
// only accept a tie with the old maximum at the physical end of the array.
export function chronologicalAppend(
  change: SolveChange, length: number, latest: number
): TimedSolve[] | null {
  if (change.remove !== 0) return null;
  const added = change.insert as TimedSolve[];
  let last = latest;
  for (let i = 0; i < added.length; ++i) {
    const solve = added[i];
    const time = solve.localCreatedAt ?? 0;
    if (!Number.isFinite(time) || !canStream(solve.millis) || time < last) return null;
    if (i === 0 && time === latest && change.start !== length) return null;
    last = time;
  }
  return added;
}
