import { AVERAGE_WINDOWS, emptyHistory, recordIfFaster, RECORD_TYPES } from "./records";
import type { RecordHistoryResult, TimedSolve } from "./records";
import { createRollingKernel, penaltyCode } from "./rollingWasm";
import { effectiveMillis, isValidSolve } from "./time";

/** One independent C++ window per record type. Callers validate millis before pushing. */
export function createRecordStream() {
  const windows: Array<(typeof AVERAGE_WINDOWS)[number] & { kernel: NonNullable<ReturnType<typeof createRollingKernel>> }> = [];
  for (const { type, n } of AVERAGE_WINDOWS) {
    const kernel = createRollingKernel(n);
    if (!kernel) return null;
    windows.push({ type, n, kernel });
  }
  const result = emptyHistory();

  return {
    push(solve: TimedSolve) {
      if (isValidSolve(solve)) recordIfFaster(result, "single", effectiveMillis(solve), solve);
      const code = penaltyCode(solve.penalty);
      for (const { type, kernel } of windows) {
        const value = kernel.push(solve.millis, code);
        if (value >= 0) recordIfFaster(result, type, value, solve);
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
