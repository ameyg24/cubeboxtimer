import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { compareModels, type ModelId } from "../src/analytics/modelComparison";
import { computeRegressionMetrics, type PredictionActualPair } from "../src/analytics/mlEvaluation";
import { buildSeededSample, SAMPLE_EVENT } from "./benchmarkData";
import { matchedForecasts } from "./matchedForecasts";

const pooled = new Map<ModelId, PredictionActualPair[]>();
let practice = 0, competitions = 0;
for (let seed = 1; seed <= 1000; seed++) {
  const { solves, competitionResults } = buildSeededSample(seed);
  practice += solves.length;
  competitions += competitionResults.length;
  // Fit inside one history. Only the errors are aggregated across seeds.
  const { metrics } = compareModels(solves, competitionResults, SAMPLE_EVENT);
  const matched = matchedForecasts(metrics);
  assert.equal(matched.size, 6);
  for (const [id, pairs] of matched) {
    assert.equal(pairs.length, 6);
    if (!pooled.has(id)) pooled.set(id, []);
    pooled.get(id)!.push(...pairs);
  }
}

process.stdout.write(`Synthetic 3x3 histories, seeds 1–1000, ${practice} solves, ${competitions} competitions\n`);
process.stdout.write("method,matched_forecasts,mae_ms,median_abs_error_ms,rmse_ms,mape_pct,bias_ms\n");
const labels: Record<ModelId, string> = {
  "practice-mean": "Historical practice mean",
  "practice-window": "14-day practice mean",
  "last-competition": "Previous competition",
  "rule-based": "Rule-based",
  "linear-regression": "Ridge",
  "nearest-neighbor": "Weighted k-NN",
};
const rows: string[] = [];
const format = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
for (const [id, pairs] of pooled) {
  const m = computeRegressionMetrics(pairs);
  process.stdout.write([id, m.evaluatedCount, m.mae, m.medianAbsoluteError, m.rmse, m.mapePct, m.bias].join(",") + "\n");
  assert(m.mae !== null && m.rmse !== null && m.mapePct !== null);
  rows.push(`| ${labels[id]} | ${format.format(m.mae)} | ${format.format(m.rmse)} | ${format.format(m.mapePct)}% |`);
}

if (process.argv.includes("--verify-docs")) {
  const doc = readFileSync("docs/architecture/model-evaluation.md", "utf8");
  const section = doc.split("## Matched synthetic forecasts")[1]?.split("\n## ")[0];
  assert(section, "Missing matched forecast section");
  const table = section.split(/\r?\n/).filter(line => line.startsWith("| "));
  assert.deepEqual(table, ["| Method | MAE (ms) | RMSE (ms) | MAPE |", ...rows]);
  process.stdout.write(`Verified ${rows.length} matched forecast rows against the published table.\n`);
}
