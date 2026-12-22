import { expect, it } from "vitest";
import { buildSampleData, SAMPLE_EVENT } from "../../../scripts/benchmarkData";
import { matchedForecasts } from "../../../scripts/matchedForecasts";
import { compareModels } from "../modelComparison";

function scores() {
  const { solves, competitionResults } = buildSampleData();
  return compareModels(solves, competitionResults, SAMPLE_EVENT).metrics;
}

it("drops the cold-start competition for all six methods", () => {
  const metrics = scores();
  const paired = matchedForecasts(metrics);
  expect(paired.size).toBe(6);
  for (const m of metrics) {
    expect(paired.get(m.modelId)).toEqual(m.cases.slice(1).map(c => ({
      actual: c.actualAverageMs, predicted: c.predictedMs,
    })));
  }
});

it.each([{ competitionId: "other" }, { date: "1990-01-01" }, { actualAverageMs: 0 }])(
  "rejects a misaligned target %o even before dropping unavailable forecasts", change => {
    const metrics = scores();
    Object.assign(metrics[1].cases[0], change);
    expect(() => matchedForecasts(metrics)).toThrow(/Misaligned/);
  }
);

it("does not pool duplicate method IDs, truncated folds or nonfinite values", () => {
  const metrics = scores();
  expect(() => matchedForecasts([...metrics, metrics[0]])).toThrow(/Incompatible/);
  metrics[0].cases[2].predictedMs = Infinity;
  expect(() => matchedForecasts(metrics)).toThrow(/Nonfinite/);
  metrics[1].cases.pop();
  expect(() => matchedForecasts(metrics)).toThrow(/Incompatible/);
});
