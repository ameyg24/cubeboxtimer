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
