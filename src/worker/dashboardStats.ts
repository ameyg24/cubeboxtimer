// Daily rows need only scalar counts, singles and the last five solves.
// Keep each local day's input order. The timestamp fallback comes from
// the request so replay never reads the system clock.

import { ao5, SingleStats } from "../analytics/averages";
import type { Solve } from "../analytics/types";
import type { PersistedSolve } from "../storage/types";

// ok -> seconds, dnf -> "DNF", insufficient -> null.
export const toDisplay = (r: { status: string; valueMs?: number }): number | string | null =>
  r.status === "ok" && typeof r.valueMs === "number"
    ? r.valueMs / 1000
    : r.status === "dnf"
    ? "DNF"
    : null;

export interface DailyStatsRow {
  day: string;
  label: string;
  count: number;
  best: number | string | null;
  mean: number | string | null;
  ao5: number | string | null;
  dnfCount: number;
}

export function computeDailyStats(solvesRaw: PersistedSolve[], now: number): DailyStatsRow[] {
  const days: Record<string, { count: number; stats: SingleStats; tail: Solve[] }> = {};
  solvesRaw.forEach((s) => {
    const ts = typeof s.id === "number" ? s.id : s.localCreatedAt || now;
    const date = new Date(ts);
    const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const day = days[dayKey] ??= { count: 0, stats: new SingleStats(), tail: [] };
    const solve = s as Solve;
    day.count++;
    day.stats.push(solve);
    // Only the most recent five arrivals can affect the final daily ao5.
    if (day.tail.length === 5) day.tail.shift();
    day.tail.push(solve);
  });

  if (!solvesRaw.length) return [];
  // Capture the current local timezone once per request, even after travel.
  const formatter = new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });
  return Object.entries(days)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, { count, stats, tail }]) => {
      const st = stats.snapshot();
      const [year, month, dayNum] = day.split("-");
      const dateObj = new Date(parseInt(year), parseInt(month) - 1, parseInt(dayNum));
      // Intl.format throws for invalid dates, unlike toLocaleDateString.
      const label = Number.isNaN(dateObj.getTime()) ? dateObj.toLocaleDateString("en-US") : formatter.format(dateObj);
      return {
        day,
        label,
        count,
        best: toDisplay(st.best),
        mean: toDisplay(st.mean),
        ao5: toDisplay(ao5(tail)),
        dnfCount: st.dnfCount,
      };
    });
}
