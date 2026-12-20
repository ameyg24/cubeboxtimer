import { expect, it } from "vitest";
import { history } from "../../../scripts/rollingData";
import { computeSessionStats } from "../../analytics/sessionStats";
import type { Solve } from "../../analytics/types";
import { computeDailyStats, toDisplay } from "../dashboardStats";

const today = new Date(2026, 0, 1, 12).getTime();
const yesterday = new Date(2025, 11, 31, 12).getTime();
function row(solve: Solve, localCreatedAt?: number) {
  return { ...solve, localCreatedAt, id: "import", cubeDimension: "3x3x3" };
}

it("agrees with full session analytics for interleaved local days", () => {
  const a = history(1000);
  const b = history(1000).reverse();
  const solves = a.flatMap((solve, i) => [row(b[i], yesterday), row(solve, today)]);
  const actual = computeDailyStats(solves, today);
  expect(actual.map(r => r.day)).toEqual(["2026-01-01", "2025-12-31"]);
  for (const [i, input] of [a, b].entries()) {
    const stats = computeSessionStats(input);
    expect(actual[i]).toMatchObject({
      count: stats.count, best: toDisplay(stats.best), mean: toDisplay(stats.mean),
      dnfCount: stats.dnfCount, ao5: toDisplay(stats.ao5),
    });
  }
});

it("uses the last five arrivals for ao5 and the entire day for best and mean", () => {
  const rows = [1, 2, 3, 4, 5, 6, 7].map((seconds, i) =>
    row({ millis: seconds * 1000, penalty: i === 3 ? "+2" : null }, today - i)
  );
  expect(computeDailyStats(rows, today)[0]).toMatchObject({
    best: 1, count: 7, mean: 30000 / 7 / 1000, ao5: 17000 / 3 / 1000,
  });
});

it("distinguishes missing averages and disqualifications on the supplied fallback day", () => {
  const invalid = row({ millis: 0, penalty: "DNF" });
  expect(computeDailyStats([], today)).toEqual([]);
  for (const n of [4, 5, 12]) {
    expect(computeDailyStats(Array(n).fill(invalid), today)).toEqual([{
      day: "2026-01-01", label: "Jan 1, 2026", count: n, best: null,
      mean: null, ao5: n < 5 ? null : "DNF", dnfCount: n,
    }]);
  }
});

it("keeps valid days visible alongside a date outside the JavaScript range", () => {
  const solves = [row({ millis: 500 }, today), row({ millis: 750 }, 1e20)];
  const rows = computeDailyStats(solves, today);
  expect(rows).toContainEqual(expect.objectContaining({ label: "Jan 1, 2026", best: 0.5 }));
  expect(rows).toContainEqual(expect.objectContaining({ label: "Invalid Date", best: 0.75 }));
});

it("retains all invalid entries in the day count while advancing the five-solve tail", () => {
  const solves = Array(200000).fill(row({ millis: 10000 }, today));
  solves[0] = row({ millis: 1 }, today);
  solves[12] = row({ millis: NaN }, today);
  solves[199995] = row({ millis: 0, penalty: "DNF" }, today);
  solves[199999] = row({ millis: 0, penalty: "DNF" }, today);
  expect(computeDailyStats(solves, today)[0]).toMatchObject({
    count: 200000, best: 0.001, dnfCount: 2, ao5: "DNF",
    mean: (199996 * 10000 + 1) / 199997 / 1000,
  });
});

it("uses a legacy numeric ID ahead of creation time at local midnight", () => {
  const midnight = new Date(2026, 0, 1).getTime();
  const before = { ...row({ millis: 9000 }, today), id: midnight - 1 };
  const after = { ...row({ millis: 5000 }, yesterday), id: midnight };
  // PersistedSolve describes modern string ids. Older local data used epoch milliseconds.
  const rows = computeDailyStats([before, after] as unknown as Parameters<typeof computeDailyStats>[0], today);
  expect(rows.map(r => [r.day, r.best])).toEqual([["2026-01-01", 5], ["2025-12-31", 9]]);
});
