// CubeBox analytics - aggregate stats for a list of solves (pure).
//
// This is the single source of truth behind the dashboard's stat cards.
// Averages are returned as AverageResult; scalar aggregates are in milliseconds.

import { sessionExtremaWasm } from "./rollingWasm";
import type { AverageResult, Solve } from "./types";
import { effectiveMillis, isValidSolve } from "./time";
import {
  ao5,
  ao12,
  ao50,
  ao100,
  bestAverageOfN,
  mo3,
  summarizeSingles,
  worstAverageOfN,
} from "./averages";

export interface SessionStats {
  count: number;
  validCount: number;
  dnfCount: number;
  plus2Count: number;

  best: AverageResult;
  worst: AverageResult;
  mean: AverageResult;
  mo3: AverageResult;
  ao5: AverageResult;
  ao12: AverageResult;
  ao50: AverageResult;
  ao100: AverageResult;

  bestAo5: AverageResult;
  worstAo5: AverageResult;
  bestAo12: AverageResult;

  /** Population standard deviation of valid solve times (ms), or null. */
  stddevMs: number | null;
  /** Sum of all valid solve times (ms). */
  totalTimeMs: number;
  /** Longest run of consecutive valid solves faster than the overall mean. */
  bestStreak: number;
}

function historicalExtrema(solves: Solve[]) {
  if (solves.length >= 256) {
    const result = sessionExtremaWasm(solves);
    if (result) return result;
  }
  return {
    bestAo5: bestAverageOfN(solves, 5),
    worstAo5: worstAverageOfN(solves, 5),
    bestAo12: bestAverageOfN(solves, 12),
  };
}

/** Forecasting needs current form and dispersion, without historical records. */
export function practiceStats(solves: Solve[]) {
  const singles = summarizeSingles(solves);
  let stddevMs: number | null = null;
  let bestStreak = 0;
  if (singles.mean.status === "ok") {
    // The final mean determines both the streak threshold and the deviations.
    // Preserve input order to match the original floating-point reduction.
    const m = singles.mean.valueMs;
    let cur = 0, squared = 0;
    for (const solve of solves) {
      if (!isValidSolve(solve)) {
        cur = 0;
        continue;
      }
      const time = effectiveMillis(solve);
      squared += (time - m) ** 2;
      cur = time < m ? cur + 1 : 0;
      if (cur > bestStreak) bestStreak = cur;
    }
    stddevMs = Math.sqrt(squared / singles.validCount);
  }

  return {
    count: solves.length,
    ...singles,
    ao5: ao5(solves),
    ao12: ao12(solves),
    ao50: ao50(solves),
    stddevMs,
    bestStreak,
  };
}

export function computeSessionStats(solvesRaw: Solve[]): SessionStats {
  const solves = Array.isArray(solvesRaw) ? solvesRaw : [];
  return {
    ...practiceStats(solves),
    mo3: mo3(solves),
    ao100: ao100(solves),
    ...historicalExtrema(solves),
  };
}
