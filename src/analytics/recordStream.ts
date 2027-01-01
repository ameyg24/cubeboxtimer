import { AVERAGE_WINDOWS, emptyHistory, recordIfFaster, RECORD_TYPES } from "./records";
import type { CurrentRecords, RecordHistoryResult, TimedSolve } from "./records";
import { createRecordKernel, penaltyCode } from "./rollingWasm";
import { effectiveMillis, isValidSolve } from "./time";

/** Four rolling windows share one Wasm instance. Callers validate millis before pushing. */
export function createRecordStream() {
  const kernel = createRecordKernel();
  if (!kernel) return null;
  const result = emptyHistory();
  // Map each PB to its chronological position, even when IDs or timestamps repeat.
  const positions: number[] = [];
  let count = 0;

  function marksBefore(events: number) {
    const marks = emptyHistory().currentRecords;
    for (let i = 0; i < events; ++i) {
      const { recordType, valueMs, timestamp, solveId } = result.history[i];
      marks[recordType] = { valueMs, timestamp, solveId };
    }
    return marks;
  }

  const seed = (rows: TimedSolve[], end: number, marks: CurrentRecords) => {
    kernel.resetRecords(marks.ao5?.valueMs ?? -1, marks.ao12?.valueMs ?? -1,
      marks.ao50?.valueMs ?? -1, marks.ao100?.valueMs ?? -1);
    // Each window needs at most its last n-1 inputs.
    for (let i = Math.max(0, end - 99); i < end; ++i) {
      if (!kernel.seedRecords(rows[i].millis, penaltyCode(rows[i].penalty), end - i)) {
        throw new RangeError("Rejected record seed");
      }
    }
  };

  return {
    push(solve: TimedSolve) {
      const mask = kernel.pushRecords(solve.millis, penaltyCode(solve.penalty));
      if (mask < 0) throw new RangeError("Rejected record input");
      if (isValidSolve(solve)) recordIfFaster(result, "single", effectiveMillis(solve), solve);
      // Read only improved averages, preserving single, ao5, ao12, ao50,
      // ao100 order on simultaneous records.
      if (mask) {
        for (let i = 0; i < AVERAGE_WINDOWS.length; ++i) {
          if (mask & (1 << i)) recordIfFaster(result, AVERAGE_WINDOWS[i].type, kernel.recordBest(i), solve);
        }
      }
      while (positions.length < result.history.length) positions.push(count);
      count++;
    },

    // Restore the unchanged prefix from sparse PB positions. Only the final
    // n-1 inputs can contribute to the next average of n.
    rewind(prefix: TimedSolve[]) {
      count = prefix.length;
      while (positions.length && positions[positions.length - 1] >= count) positions.pop();
      result.history.length = positions.length;
      result.currentRecords = marksBefore(positions.length);
      seed(prefix, count, result.currentRecords);
    },

    // Neither a later append nor a caller mutating a response may affect other responses.
    snapshot(): RecordHistoryResult {
      const { currentRecords } = emptyHistory();
      for (const type of RECORD_TYPES) {
        const mark = result.currentRecords[type];
        if (mark) currentRecords[type] = { ...mark };
      }
      return { currentRecords, history: result.history.map(event => ({ ...event })) };
    },
  };
}
