import { deepStrictEqual, strictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { createRecordStream } from "../src/analytics/recordStream";
import { computeRecordHistory, type RecordHistoryResult, type TimedSolve } from "../src/analytics/records";
import { history } from "./rollingData";

const count = 5000, warmup = 40, rounds = 501;
type Trace = "penalty" | "delete" | "winner";

function percentiles(samples: number[]) {
  samples.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(q =>
    (1000 * samples[Math.ceil(q * samples.length) - 1]).toFixed(2)).join("/");
}

// Both strategies receive the same already edited chronological array.
// Exclude mutation, snapshot construction and assertions from the timers.
function compare(distance: number, trace: Trace) {
  const rows: TimedSolve[] = history(count).map((s, i) => ({ ...s, id: String(i), localCreatedAt: i }));
  const target = count - distance - 1;
  if (trace === "winner") rows[target] = { ...rows[target], millis: 1, penalty: null };

  const suffix = createRecordStream(), bounded = createRecordStream();
  if (!suffix || !bounded) throw Error("Record crossover requires Wasm");
  for (const row of rows) {
    suffix.push(row);
    bounded.push(row);
  }
  deepStrictEqual(suffix.snapshot(), computeRecordHistory(rows));
  const times: number[][] = [[], []];
  for (let step = 0; step < warmup + rounds; ++step) {
    const index = rows.length - distance - 1;
    if (trace === "delete") rows.splice(index, 1);
    else rows[index] = { ...rows[index], penalty: step % 2 ? "+2" : "DNF" };
    for (let pass = 0; pass < 2; ++pass) {
      const strategy = (step + pass) % 2;
      const start = performance.now();
      if (strategy === 0) {
        suffix.rewind(rows, index);
        for (let i = index; i < rows.length; ++i) suffix.push(rows[i]);
      } else bounded.repair(rows, index);
      const elapsed = performance.now() - start;
      if (step >= warmup) times[strategy].push(elapsed);
    }
    const result: RecordHistoryResult = suffix.snapshot();
    deepStrictEqual(result, bounded.snapshot());
    if (trace === "winner") strictEqual(result.currentRecords.single?.solveId === String(target), step % 2 === 1);
  }
  deepStrictEqual(bounded.snapshot(), computeRecordHistory(rows));
  console.log(`| ${trace} ${distance} | ${times.map(percentiles).join(" | ")} |`);
}

for (const trace of ["penalty", "delete", "winner"] as const) {
  for (const distance of [100, 112, 128, 144, 160, 192, 256, 512, 1023]) compare(distance, trace);
}
