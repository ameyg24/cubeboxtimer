// CubeBox analytics - prediction backtesting (pure).
//
// Answers "how accurate have our predictions actually been?" by replaying
// history: for every competition, simulate the exact prediction
// predictCompetitionResult would have produced immediately before that
// competition happened, using only competitions strictly earlier than it,
// then compare that simulated prediction to what actually happened.
//
// The live and historical paths share forecastFromPractice. Each group
// of tied targets sees only the practice and labels available at its cutoff.

import { mean } from "./averages";
import type { ConfidenceLevel, CompetitionResultInput, PracticeVsOfficial, TimedPracticeSolve } from "./competitionPrediction";
import { practiceWindows, DEFAULT_PRACTICE_WINDOW_DAYS, forecastFromPractice } from "./competitionPrediction";
import { median } from "./mlEvaluation";

export interface BacktestCase {
  competitionId: string;
  /** ISO date string, as supplied on the competition result. */
  date: string;
  predictedAverageMs: number;
  /** The prediction's confidence interval at the time, for calibration.ts. Set whenever the prediction itself is. */
  confidenceRangeMs: [number, number] | null;
  actualAverageMs: number;
  absoluteErrorMs: number;
  /** |predicted - actual| / actual, as a percent. Always >= 0. */
  percentErrorPct: number;
  /** (actual - predicted) / actual, as a percent. Positive = prediction was optimistic (too fast); negative = pessimistic (too slow). */
  biasPct: number;
  adjustmentFactorPctUsed: number | null;
  confidenceLevelUsed: ConfidenceLevel;
}

export interface BacktestSummary {
  evaluatedCount: number;
  averageAbsoluteErrorPct: number | null;
  medianAbsoluteErrorPct: number | null;
  rmsePct: number | null;
  /** Mean of biasPct across evaluated cases. Positive = predictions trended optimistic; negative = pessimistic. */
  averageBiasPct: number | null;
  /** Smallest percentErrorPct. */
  bestCase: BacktestCase | null;
  /** Largest percentErrorPct. */
  worstCase: BacktestCase | null;
}

export interface BacktestResult {
  event: string;
  /** Chronological order, oldest first. Reverse for "newest first" display. */
  cases: BacktestCase[];
  summary: BacktestSummary;
}

function numericMean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function summarizeBacktest(cases: BacktestCase[]): BacktestSummary {
  if (cases.length === 0) {
    return {
      evaluatedCount: 0,
      averageAbsoluteErrorPct: null,
      medianAbsoluteErrorPct: null,
      rmsePct: null,
      averageBiasPct: null,
      bestCase: null,
      worstCase: null,
    };
  }

  const percentErrors = cases.map((c) => c.percentErrorPct);

  return {
    evaluatedCount: cases.length,
    averageAbsoluteErrorPct: numericMean(percentErrors),
    medianAbsoluteErrorPct: median(percentErrors),
    rmsePct: Math.sqrt(numericMean(percentErrors.map((e) => e ** 2))),
    averageBiasPct: numericMean(cases.map((c) => c.biasPct)),
    bestCase: cases.reduce((a, b) => (b.percentErrorPct < a.percentErrorPct ? b : a)),
    worstCase: cases.reduce((a, b) => (b.percentErrorPct > a.percentErrorPct ? b : a)),
  };
}

/** Compute each practice window once and publish labels only after all
 * forecasts at the same timestamp have been consumed. State is per replay. */
export function* walkForward(
  solves: TimedPracticeSolve[],
  results: CompetitionResultInput[],
  event: string,
  windowDays: number
) {
  const usable = results.flatMap(r => {
    const dateMs = Date.parse(r.date);
    return r.averageMs !== null && Number.isFinite(r.averageMs) && Number.isFinite(dateMs)
      ? [{ id: r.id, date: r.date, dateMs, averageMs: r.averageMs }] : [];
  }).sort((a, b) => a.dateMs - b.dateMs);

  if (!usable.length) return;
  const windowAt = practiceWindows(solves, event, windowDays);
  const pairs: PracticeVsOfficial[] = [];
  let priorPredictionErrorMs: number | null = null;
  for (let start = 0; start < usable.length;) {
    const cutoff = usable[start].dateMs;
    let end = start + 1;
    while (end < usable.length && usable[end].dateMs === cutoff) end++;
    const targets = usable.slice(start, end);
    const window = windowAt(cutoff);
    const average = mean(window.solves);
    const prediction = forecastFromPractice(average.status === "ok" ? average.valueMs : null, pairs);
    yield { targets, window, prediction, priorPredictionErrorMs };

    for (const target of targets) {
      if (prediction.predictedAverageMs !== null) {
        priorPredictionErrorMs = Math.abs(prediction.predictedAverageMs - target.averageMs);
      }
      if (average.status === "ok") pairs.push({
        competitionId: target.id, practiceAverageMs: average.valueMs, officialAverageMs: target.averageMs,
      });
    }
    start = end;
  }
}

/** Score every eligible target in stable chronological order. */
export function runBacktest(
  allSolvesForEvent: TimedPracticeSolve[],
  allResultsForEvent: CompetitionResultInput[],
  event: string,
  windowDays: number = DEFAULT_PRACTICE_WINDOW_DAYS
): BacktestResult {
  const solves = Array.isArray(allSolvesForEvent) ? allSolvesForEvent : [];
  const results = Array.isArray(allResultsForEvent) ? allResultsForEvent : [];
  const cases: BacktestCase[] = [];
  for (const { targets, prediction } of walkForward(solves, results, event, windowDays)) {
    const { predictedAverageMs } = prediction;
    if (predictedAverageMs === null) continue;
    for (const target of targets) {
      const actualAverageMs = target.averageMs;
      const absoluteErrorMs = Math.abs(predictedAverageMs - actualAverageMs);

      cases.push({
        competitionId: target.id,
        date: target.date,
        predictedAverageMs,
        confidenceRangeMs: prediction.confidenceRangeMs ? [...prediction.confidenceRangeMs] : null,
        actualAverageMs,
        absoluteErrorMs,
        percentErrorPct: (absoluteErrorMs / actualAverageMs) * 100,
        biasPct: ((actualAverageMs - predictedAverageMs) / actualAverageMs) * 100,
        adjustmentFactorPctUsed: prediction.adjustmentFactorPct,
        confidenceLevelUsed: prediction.confidenceLevel,
      });
    }
  }

  return { event, cases, summary: summarizeBacktest(cases) };
}
