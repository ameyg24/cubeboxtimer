import { AVERAGE_WINDOWS, emptyHistory, recordIfFaster, RECORD_TYPES } from "./records";
import type { RecordHistoryResult, TimedSolve } from "./records";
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
      result.currentRecords = emptyHistory().currentRecords;
      for (const { recordType, valueMs, timestamp, solveId } of result.history) {
        result.currentRecords[recordType] = { valueMs, timestamp, solveId };
      }
      const marks = result.currentRecords;
      kernel.resetRecords(marks.ao5?.valueMs ?? -1, marks.ao12?.valueMs ?? -1,
        marks.ao50?.valueMs ?? -1, marks.ao100?.valueMs ?? -1);
      // The longest window needs 99 retained solves. C++ routes each
      // seed to only the windows that will still need it on the next push.
      for (let i = Math.max(0, count - 99); i < count; ++i) {
        if (!kernel.seedRecords(prefix[i].millis, penaltyCode(prefix[i].penalty), count - i)) {
          throw new RangeError("Rejected record seed");
        }
      }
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
