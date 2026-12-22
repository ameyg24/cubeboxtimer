import { deepStrictEqual } from "node:assert";
import { compareModels } from "../src/analytics/modelComparison";
import { buildSeededSample, SAMPLE_EVENT } from "./benchmarkData";

const root = process.env.WALK_BASELINE;
if (!root) throw new Error("Run npm run verify:forecasts");
const old: typeof import("../src/analytics/modelComparison") = await import(`${root}/modelComparison.ts`);

let slots = 0;
for (let seed = 1; seed <= 1000; seed++) {
  const { solves, competitionResults } = buildSeededSample(seed);
  const actual = compareModels(solves, competitionResults, SAMPLE_EVENT);
  const expected = old.compareModels(solves, competitionResults, SAMPLE_EVENT);
  deepStrictEqual(actual, expected, `Different model comparison for seed ${seed}`);
  for (const metric of actual.metrics) slots += metric.cases.length;
}
process.stdout.write(`Verified ${slots} synthetic forecast slots including nulls across 1,000 histories.\n`);
