import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { rollingReference } from "../src/analytics/averages";
import { AVERAGE_WINDOWS, emptyHistory, recordIfFaster } from "../src/analytics/records";
import { createRecordKernel, penaltyCode } from "../src/analytics/rollingWasm";
import { createRecordStream } from "../src/analytics/recordStream";
import { effectiveMillis, isValidSolve } from "../src/analytics/time";
import { history } from "./rollingData";

// Force the TypeScript sorting oracle even above the normal Wasm threshold.
const solves = history(100000).map((s, i) => ({ ...s, id: String(i), localCreatedAt: i }));
const columns = AVERAGE_WINDOWS.map(w => rollingReference(solves, w.n));
const expected = emptyHistory();
const kernel = createRecordKernel();
const stream = createRecordStream();
ok(kernel && stream, "Record verification requires WebAssembly");
let windows = 0;
for (const [i, solve] of solves.entries()) {
  if (isValidSolve(solve)) recordIfFaster(expected, "single", effectiveMillis(solve), solve);
  let mask = 0;
  for (const [j, { type, n }] of AVERAGE_WINDOWS.entries()) {
    const result = columns[j][i];
    if (i + 1 >= n) windows++;
    if (result.status !== "ok") continue;
    const prior = expected.currentRecords[type];
    if (!prior || result.valueMs < prior.valueMs) mask |= 1 << j;
    recordIfFaster(expected, type, result.valueMs, solve);
  }
  strictEqual(kernel.pushRecords(solve.millis, penaltyCode(solve.penalty)), mask, "Mask at solve " + i);
  for (const [j, { type }] of AVERAGE_WINDOWS.entries()) {
    strictEqual(kernel.recordBest(j), expected.currentRecords[type]?.valueMs ?? -1, type + " at solve " + i);
  }
  stream.push(solve);
}
deepStrictEqual(stream.snapshot(), expected);
process.stdout.write(`Verified ${solves.length} masks, ${windows} complete windows and ${expected.history.length} timeline events against TypeScript sorting.\n`);
