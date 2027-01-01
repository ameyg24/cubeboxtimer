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
    // Materialize at most one mark per record type, even on dense timelines.
    let missing = RECORD_TYPES.length;
    for (let i = events - 1; i >= 0 && missing; --i) {
      const { recordType, valueMs, timestamp, solveId } = result.history[i];
      if (marks[recordType]) continue;
      marks[recordType] = { valueMs, timestamp, solveId };
      missing--;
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
    rewind(prefix: TimedSolve[], length = prefix.length) {
      count = length;
      while (positions.length && positions[positions.length - 1] >= count) positions.pop();
      result.history.length = positions.length;
      result.currentRecords = marksBefore(positions.length);
      seed(prefix, count, result.currentRecords);
    },

    // Called with the owned, already corrected chronological array. A single
    // replacement affects at most 100 window endings. A deletion removes one
    // ending and can change the next 99. Beyond that all inputs agree again.
    repair(rows: TimedSolve[], index: number) {
      const deleted = rows.length === count - 1;
      if ((!deleted && rows.length !== count) || !Number.isInteger(index) ||
          index < 0 || index + 100 >= count) throw new RangeError("Invalid historical edit");

      let first = positions.length;
      while (first && positions[first - 1] >= index) first--;
      const oldEnd = index + 100;
      let changed = first < positions.length && positions[first] < oldEnd;
      if (!changed) {
        // Compare against the marks at the edit, never a later faster PB.
        const marks = marksBefore(first);
        seed(rows, index, marks);
        const end = deleted ? oldEnd - 1 : oldEnd;
        for (let i = index; i < end; ++i) {
          const row = rows[i];
          if ((isValidSolve(row) && (!marks.single || effectiveMillis(row) < marks.single.valueMs)) ||
              kernel.pushRecords(row.millis, penaltyCode(row.penalty)) !== 0) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        // A lost or new mark can change every later threshold.
        this.rewind(rows, index);
        for (let i = index; i < rows.length; i++) this.push(rows[i]);
      } else {
        if (deleted) for (let i = first; i < positions.length; i++) positions[i]--;
        count = rows.length;
        seed(rows, count, result.currentRecords);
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
