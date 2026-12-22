import { expect, it } from "vitest";
import { history } from "../../../scripts/rollingData";
import { mean } from "../averages";
import { runBacktest } from "../backtesting";
import {
  computePracticeWindow, practiceWindows, predictCompetitionResult,
  type CompetitionResultInput, type TimedPracticeSolve,
} from "../competitionPrediction";
import { buildMlDataset } from "../mlDataset";
import { compareModels, runFeatureAblation } from "../modelComparison";
import { buildFeatureVector } from "../predictionFeatures";
import { MODEL_FEATURE_KEYS } from "../predictionModels";

const event = "3x3x3";
const day = 86400000;
const result = (d: number, averageMs: number | null = 10000): CompetitionResultInput => ({
  event, id: "duplicate", date: new Date(d * day).toISOString(), averageMs,
});
const solve = (d: number, millis = 10000): TimedPracticeSolve => ({ localCreatedAt: d * day, millis });

// An intentionally independent split using live forecasts, not the optimized
// traversal. Recompute all features separately for each target timestamp.
function checkReplay(solves: TimedPracticeSolve[], results: CompetitionResultInput[], days: number) {
  const valid = results.filter(r => Number.isFinite(r.averageMs) && Number.isFinite(Date.parse(r.date)))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const expected = [];
  const dataset = buildMlDataset(solves, results, event, days);
  expect(dataset.rows).toHaveLength(valid.length);
  for (const [i, target] of valid.entries()) {
    const date = Date.parse(target.date);
    const prior = valid.filter(r => Date.parse(r.date) < date);
    const live = predictCompetitionResult(solves, prior, event, date, days);
    expect(dataset.rows[i].features).toEqual(buildFeatureVector(solves, event, date, prior, days));
    if (live.predictedAverageMs === null) continue;
    expected.push({
      competitionId: target.id, date: target.date,
      actualAverageMs: target.averageMs, predictedAverageMs: live.predictedAverageMs,
      adjustmentFactorPctUsed: live.adjustmentFactorPct,
      confidenceLevelUsed: live.confidenceLevel, confidenceRangeMs: live.confidenceRangeMs,
    });
  }
  expect(runBacktest(solves, results, event, days).cases).toMatchObject(expected);
}

it("agrees with live inference for overlapping windows, shuffled labels and ties", () => {
  const solves = history(420).map((s, i) => ({ ...s, localCreatedAt: i * day / 10 }));
  const results = [30, 20, 7, 40, 20, 25, 1, 12].map((d, i) => result(d, 13000 + 100 * i));
  checkReplay(solves, results, 14);
});

it("includes the lower bound and excludes all solves exactly at the cutoff", () => {
  const input = [0, 0, 1, 1, 2, 2, 31, 33].map((d, i) => solve(d, i));
  const read = practiceWindows(input, event, 2);
  for (const end of [-1, 0, 1, 1, 2, 3, 4, 31, 34, 100]) {
    expect(read(end * day)).toEqual(computePracticeWindow(input, event, end * day, 2));
  }
});

it.each([0, 0.5, -1, NaN, Infinity])("matches filtered practice for a %s day width", days => {
  const input = [-2, 0, 0.5, 1, 1.5, 3, 4].map(d => solve(d));
  const read = practiceWindows(input, event, days);
  for (const d of [0, 1, 4, 10]) {
    expect(read(d * day)).toEqual(computePracticeWindow(input, event, d * day, days));
  }
});

it("retains input order and skips undated solves across session boundaries", () => {
  const input = history(300).map((s, i) => ({ ...s, localCreatedAt: (i * 29 % 47) * day }));
  checkReplay([...input, { millis: 1 }, { millis: 1, localCreatedAt: NaN }],
    [result(7), result(24), result(36), result(49)], 17);
});
