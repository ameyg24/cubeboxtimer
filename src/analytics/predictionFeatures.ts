// CubeBox analytics - feature engineering for the ML-style prediction
// models (pure). Turns solve history + competition history, as of a single
// point in time, into a fixed-shape numeric feature vector. Every feature
// is computed only from data strictly before `referenceDateMs` - this file
// is the one place that invariant is enforced, so predictionModels.ts and
// modelComparison.ts never have to re-derive it.

import type { CompetitionResultInput, TimedPracticeSolve } from "./competitionPrediction";
import { computePracticeWindow, DEFAULT_PRACTICE_WINDOW_DAYS } from "./competitionPrediction";
import { ao5, ao12, ao50, best } from "./averages";
import { computeSessionStats } from "./sessionStats";
import { runBacktest } from "./backtesting";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface FeatureVector {
  practiceMeanMs: number | null;
  practiceAo5Ms: number | null;
  practiceAo12Ms: number | null;
  practiceAo50Ms: number | null;
  practiceCount: number;
  /** Population stddev of the practice window's valid solves, ms. */
  practiceStddevMs: number | null;
  dnfRatePct: number;
  plus2RatePct: number;
  practiceBestMs: number | null;
  /** Null with no prior competition to measure from. */
  daysSincePreviousCompetition: number | null;
  /** Mean gap between consecutive prior competitions, days. Null with fewer than 2 prior. */
  averageCompetitionGapDays: number | null;
  priorCompetitionCount: number;
  /**
   * Rule-based model's absolute error (ms) on the most recent prior
   * competition it could actually score - i.e. the last entry runBacktest
   * produces over `priorResults`. Null when there isn't one (fewer than 2
   * prior competitions, or no practice data existed at the time).
   */
  priorPredictionErrorMs: number | null;
}

/**
 * Builds a feature vector as of `referenceDateMs`, using only solves and
 * competitions strictly before it - `priorResults` is filtered defensively
 * here rather than trusting the caller, so a leakage bug elsewhere can't
 * silently corrupt training data. `allSolvesForEvent` should be every known
 * solve for the event (not just recent ones); computePracticeWindow already
 * only looks backward from `referenceDateMs`, so no equivalent solve-side
 * filter is needed.
 */
export function buildFeatureVector(
  allSolvesForEvent: TimedPracticeSolve[],
  event: string,
  referenceDateMs: number,
  priorResults: CompetitionResultInput[],
  windowDays: number = DEFAULT_PRACTICE_WINDOW_DAYS
): FeatureVector {
  const solves = Array.isArray(allSolvesForEvent) ? allSolvesForEvent : [];
  const priors = (Array.isArray(priorResults) ? priorResults : [])
    .filter((r) => Number.isFinite(Date.parse(r.date)) && Date.parse(r.date) < referenceDateMs)
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

  const window = computePracticeWindow(solves, event, referenceDateMs, windowDays);
  const { cases } = runBacktest(solves, priors, event, windowDays);
  const priorError = cases[cases.length - 1]?.absoluteErrorMs ?? null;
  return featuresForWindow(window.solves, referenceDateMs, priors.map(r => Date.parse(r.date)), priorError);
}

/** Internal projection for a window and ordered history already cut off at referenceDateMs. */
export function featuresForWindow(
  solves: TimedPracticeSolve[], referenceDateMs: number,
  priorDates: readonly number[], priorPredictionErrorMs: number | null
): FeatureVector {
  const stats = computeSessionStats(solves);

  const practiceMeanMs = stats.mean.status === "ok" ? stats.mean.valueMs : null;
  const ao5Result = ao5(solves);
  const practiceAo5Ms = ao5Result.status === "ok" ? ao5Result.valueMs : null;
  const ao12Result = ao12(solves);
  const practiceAo12Ms = ao12Result.status === "ok" ? ao12Result.valueMs : null;
  const ao50Result = ao50(solves);
  const practiceAo50Ms = ao50Result.status === "ok" ? ao50Result.valueMs : null;
  const bestResult = best(solves);
  const practiceBestMs = bestResult.status === "ok" ? bestResult.valueMs : null;

  const dnfRatePct = stats.count > 0 ? (stats.dnfCount / stats.count) * 100 : 0;
  const plus2RatePct = stats.count > 0 ? (stats.plus2Count / stats.count) * 100 : 0;

  let daysSincePreviousCompetition: number | null = null;
  let averageCompetitionGapDays: number | null = null;
  if (priorDates.length > 0) {
    const mostRecentMs = priorDates[priorDates.length - 1];
    daysSincePreviousCompetition = (referenceDateMs - mostRecentMs) / MS_PER_DAY;
  }
  if (priorDates.length >= 2) {
    const gaps: number[] = [];
    for (let i = 1; i < priorDates.length; i++) {
      gaps.push((priorDates[i] - priorDates[i - 1]) / MS_PER_DAY);
    }
    averageCompetitionGapDays = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  }

  return {
    practiceMeanMs,
    practiceAo5Ms,
    practiceAo12Ms,
    practiceAo50Ms,
    practiceCount: solves.length,
    practiceStddevMs: stats.stddevMs,
    dnfRatePct,
    plus2RatePct,
    practiceBestMs,
    daysSincePreviousCompetition,
    averageCompetitionGapDays,
    priorCompetitionCount: priorDates.length,
    priorPredictionErrorMs,
  };
}
