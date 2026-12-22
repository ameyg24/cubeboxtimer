import { expect, it } from "vitest";
import { history } from "../../../scripts/rollingData";
import { mean, rollingAverageOfN } from "../averages";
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

it("withholds all tied labels, including equivalent timestamps in different zones", () => {
  const input = [0, 1, 2, 3].map(d => solve(d));
  const tied = { ...result(3, 8000), date: "1970-01-03T19:00:00-05:00" };
  const labels = [result(1), result(2), result(3), tied, result(4)];
  const dataset = buildMlDataset(input, labels, event);
  expect(dataset.cases.map(c => c.trainingRows.length)).toEqual([1, 2, 2, 4]);
  expect(dataset.rows[2].features).toEqual(dataset.rows[3].features);
  const baseline = compareModels(input, labels, event);
  const changed = compareModels(input, labels.map((r, i) => i === 2 ? { ...r, averageMs: 90000 } : r), event);
  for (const [i, m] of baseline.metrics.entries()) {
    expect(m.cases[2].predictedMs).toBe(changed.metrics[i].cases[2].predictedMs);
  }
});

it("does not share feature objects or training arrays between tied examples", () => {
  const dataset = buildMlDataset([solve(0)], [result(1), result(2), result(2)], event);
  dataset.rows[1].features.practiceMeanMs = 1;
  dataset.cases[0].trainingRows.length = 0;
  expect(dataset.rows[2].features.practiceMeanMs).toBe(10000);
  expect(dataset.cases[1].trainingRows).toHaveLength(1);
});

it("uses the last scored tie in stable order and retains its error over empty windows", () => {
  const input = [solve(0), solve(5), { ...solve(10), penalty: "DNF" as const }, solve(20)];
  const labels = [result(1), result(6, 12000), result(6, 13000), result(11), result(16), result(21)];
  const dataset = buildMlDataset(input, labels, event, 2);
  expect(dataset.rows.map(r => r.features.priorPredictionErrorMs))
    .toEqual([null, null, null, 3000, 3000, 3000]);
  checkReplay(input, labels, 2);
});

it("filters missing and invalid targets before computing the next fold", () => {
  const input = [solve(0), solve(10), solve(20)];
  const labels = [result(1), result(4, null), result(5, Infinity),
    { ...result(7), date: "invalid" }, result(11), result(21)];
  checkReplay(input, labels, 8);
  expect(buildMlDataset(input, labels, event, 8).rows.map(r => r.features.priorCompetitionCount))
    .toEqual([0, 1, 2]);
});

it("keeps cumulative means exact for penalties, fractional times and interrupted chronology", () => {
  const input = [solve(0, 0.5), { ...solve(1), penalty: "+2" as const },
    { ...solve(2), penalty: "DNF" as const }, solve(3, 8000.75), solve(4, 2)];
  for (const solves of [input, [...input].reverse(), [...input, { millis: 8 }]]) {
    const labels = [1, 2, 2, 3, 4, 5].map(d => result(d));
    const metric = compareModels(solves, labels, event).metrics.find(m => m.modelId === "practice-mean")!;
    for (const c of metric.cases) {
      const m = mean(solves.filter(s => "localCreatedAt" in s && s.localCreatedAt! < Date.parse(c.date)));
      expect(c.predictedMs).toBe(m.status === "ok" ? m.valueMs : null);
    }
  }
});

it("keeps all six earlier forecasts unchanged after corrupting future input", () => {
  const input = history(500).map((s, i) => ({ ...s, localCreatedAt: i * day / 10 }));
  const labels = [5, 10, 15, 20, 25, 30, 35, 40].map(d => result(d, 9000 + d * 101));
  const previous = compareModels(input, labels, event);
  const corrupted = compareModels(
    input.map(s => s.localCreatedAt >= 25 * day ? { ...s, millis: 0 } : s),
    labels.map(r => Date.parse(r.date) > 25 * day ? { ...r, averageMs: 1 } : r), event
  );
  for (const [i, metric] of previous.metrics.entries()) {
    expect(corrupted.metrics[i].cases.slice(0, 4)).toEqual(metric.cases.slice(0, 4));
  }
});

it("matches independent refits with each feature omitted", () => {
  const input = history(460).map((s, i) => ({ ...s, localCreatedAt: i * day / 10 }));
  const labels = [5, 9, 15, 15, 20, 25, 31, 38, 60].map(d => result(d, 10000 + d * 100));
  const ablated = runFeatureAblation(input, labels, event, 5);
  for (const { removedFeature, metrics } of ablated.entries) {
    const keys = MODEL_FEATURE_KEYS.filter(k => k !== removedFeature);
    const reference = compareModels(input, labels, event, 5, keys);
    for (const score of metrics) {
      expect(reference.metrics.find(m => m.modelId === score.modelId)).toMatchObject(score);
    }
  }
});

it("keeps ordered timestamp reads linear across many competition cutoffs", () => {
  let reads = 0;
  const solves = Array.from({ length: 2000 }, (_, i) => ({
    millis: 10000 + i,
    get localCreatedAt() {
      reads++;
      return i * day;
    },
  }));
  const labels = Array.from({ length: 40 }, (_, i) => result((i + 1) * 50));
  expect(compareModels(solves, labels, event).metrics[0].evaluatedCount).toBe(39);
  // Two order checks and three monotone cursors, plus end comparisons.
  expect(reads).toBeLessThanOrEqual(5 * solves.length + 3 * labels.length);
});

it("shares ordered practice windows across every ablated fit", () => {
  let reads = 0;
  const solves = Array.from({ length: 1000 }, (_, i) => ({
    millis: 8000 + i,
    get localCreatedAt() {
      reads++;
      return i * day;
    },
  }));
  const labels = Array.from({ length: 20 }, (_, i) => result((i + 1) * 50));
  expect(runFeatureAblation(solves, labels, event).entries).toHaveLength(4);
  expect(reads).toBeLessThanOrEqual(3 * solves.length + 2 * labels.length);
});

it("scores a zero practice mean but excludes it from later adjustment denominators", () => {
  const solves = [solve(0), solve(8, 0), { ...solve(16), penalty: "DNF" as const }, solve(24)];
  const labels = [result(1), result(9), result(17), result(25)];
  const cases = runBacktest(solves, labels, event, 4).cases;
  expect(cases.map(c => c.predictedAverageMs)).toEqual([0, 10000]);
  checkReplay(solves, labels, 4);
});

it.each([254, 256, 1000])("matches the last rolling ao5 when predicting from %i solves", n => {
  const input = history(n).map((s, i) => ({ ...s, localCreatedAt: i }));
  for (const disqualified of [0, 1, 2]) {
    if (disqualified) input[n - disqualified].penalty = "DNF";
    const expected = rollingAverageOfN(input, 5)[n - 1];
    const live = predictCompetitionResult(input, [], event, day);
    expect(live.recentFormMs).toBe(expected.status === "ok" ? expected.valueMs : null);
  }
});

it("does not expose later practice when revisiting an earlier cutoff", () => {
  const input = [1, 2, 3, 4, 5, 6].map(d => solve(d));
  const read = practiceWindows(input, event, 3);
  for (const d of [5, 2, 1, NaN, 4, 6, 7]) {
    expect(read(d * day)).toEqual(computePracticeWindow(input, event, d * day, 3));
  }
});
