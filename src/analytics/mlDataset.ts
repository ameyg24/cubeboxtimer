// CubeBox analytics - model-ready dataset builder (pure).
//
// walkForward prepares one cutoff at a time. Tied targets are projected
// from identical evidence before any of them enter the training history.

import type { CompetitionResultInput, TimedPracticeSolve } from "./competitionPrediction";
import { DEFAULT_PRACTICE_WINDOW_DAYS } from "./competitionPrediction";
import { walkForward } from "./backtesting";
import { featuresForWindow } from "./predictionFeatures";
import type { FeatureVector } from "./predictionFeatures";
import { MODEL_FEATURE_KEYS, toModelVector } from "./predictionModels";

export interface DatasetRow {
  competitionId: string;
  /** ISO date string, as supplied on the competition result. */
  date: string;
  dateMs: number;
  features: FeatureVector;
  targetAverageMs: number;
}

export interface WalkForwardCase {
  target: DatasetRow;
  /** Rows strictly earlier than the target - a same-day competition is never training data for it. */
  trainingRows: DatasetRow[];
}

export interface DatasetStats {
  rowCount: number;
  caseCount: number;
  /** Results dropped for having no usable average or an unparseable date. */
  excludedCount: number;
  /** Rows whose practice window was empty (no model-usable feature vector). */
  rowsWithoutPracticeData: number;
  targetMeanMs: number | null;
  targetMinMs: number | null;
  targetMaxMs: number | null;
}

export interface MlDataset {
  event: string;
  /** Chronological, oldest first. */
  rows: DatasetRow[];
  cases: WalkForwardCase[];
  stats: DatasetStats;
}

export function buildMlDataset(
  allSolvesForEvent: TimedPracticeSolve[],
  allResultsForEvent: CompetitionResultInput[],
  event: string,
  windowDays: number = DEFAULT_PRACTICE_WINDOW_DAYS
): MlDataset {
  return prepareEvaluation(allSolvesForEvent, allResultsForEvent, event, windowDays).dataset;
}

// The rule predictor produces one value per distinct cutoff. Keep it out
// of the feature matrix and public dataset, and never key it by a solve ID.
export function prepareEvaluation(
  allSolvesForEvent: TimedPracticeSolve[],
  allResultsForEvent: CompetitionResultInput[],
  event: string,
  windowDays: number
) {
  const ruleByDate = new Map<number, number | null>();
  const solves = Array.isArray(allSolvesForEvent) ? allSolvesForEvent : [];
  const results = Array.isArray(allResultsForEvent) ? allResultsForEvent : [];

  const rows: DatasetRow[] = [];
  const cases: WalkForwardCase[] = [];
  const priorDates: number[] = [];
  for (const { targets, window, prediction, priorPredictionErrorMs } of walkForward(solves, results, event, windowDays)) {
    ruleByDate.set(window.endMs, prediction.predictedAverageMs);
    const features = featuresForWindow(window.solves, window.endMs, priorDates, priorPredictionErrorMs);
    const priorCount = rows.length;
    for (const result of targets) {
      const target = {
        competitionId: result.id, date: result.date, dateMs: result.dateMs,
        targetAverageMs: result.averageMs, features: { ...features },
      };
      if (priorCount > 0) cases.push({ target, trainingRows: rows.slice(0, priorCount) });
      rows.push(target);
      priorDates.push(result.dateMs);
    }
  }

  const targets = rows.map((r) => r.targetAverageMs);
  const dataset: MlDataset = {
    event,
    rows,
    cases,
    stats: {
      rowCount: rows.length,
      caseCount: cases.length,
      excludedCount: results.length - rows.length,
      rowsWithoutPracticeData: rows.filter((r) => toModelVector(r.features) === null).length,
      targetMeanMs: targets.length > 0 ? targets.reduce((a, b) => a + b, 0) / targets.length : null,
      targetMinMs: targets.length > 0 ? Math.min(...targets) : null,
      targetMaxMs: targets.length > 0 ? Math.max(...targets) : null,
    },
  };
  return { dataset, ruleByDate };
}

export interface FeatureMatrix {
  /** Column order, identical to what the models train on (MODEL_FEATURE_KEYS). */
  columns: readonly string[];
  matrix: number[][];
  targets: number[];
  /** competitionId per matrix row; rows without practice data are excluded. */
  rowIds: string[];
}

export function toFeatureMatrix(rows: DatasetRow[]): FeatureMatrix {
  const matrix: number[][] = [];
  const targets: number[] = [];
  const rowIds: string[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const vector = toModelVector(row.features);
    if (vector === null) continue;
    matrix.push(vector);
    targets.push(row.targetAverageMs);
    rowIds.push(row.competitionId);
  }
  return { columns: MODEL_FEATURE_KEYS, matrix, targets, rowIds };
}
