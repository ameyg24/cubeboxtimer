import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { compareModels, runFeatureAblation } from "../src/analytics/modelComparison";
import { buildMlDataset } from "../src/analytics/mlDataset";
import { runBacktest } from "../src/analytics/backtesting";
import { history } from "./rollingData";

const root = process.env.WALK_BASELINE;
if (!root) throw new Error("Run npm run benchmark:walk-forward");
const old: typeof import("../src/analytics/modelComparison") = await import(`${root}/modelComparison.ts`);
const priorRows: typeof import("../src/analytics/mlDataset") = await import(`${root}/mlDataset.ts`);
const priorBacktest: typeof import("../src/analytics/backtesting") = await import(`${root}/backtesting.ts`);

const event = "3x3x3";
const day = 86400000;
const base = Date.UTC(2020, 0, 1);
const solves = history(25000).map((s, i) => ({ ...s, localCreatedAt: base + i * day / 25 }));
const results = Array.from({ length: 24 }, (_, i) => ({
  id: String(i), event, date: new Date(base + (i + 1) * 40 * day).toISOString(), averageMs: 17000 + i * 10,
}));

function percentiles(times: number[]) {
  times.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(p => times[Math.ceil(times.length * p) - 1].toFixed(3)).join("/");
}

function compare(label: string, before: () => unknown, after: () => unknown) {
  const measurements: number[][] = [[], []];
  const calls = [before, after];
  const outputs: unknown[] = [];
  for (let i = 0; i < 106; ++i) {
    for (const side of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      outputs[side] = calls[side]();
      const elapsed = performance.now() - start;
      if (i >= 5) measurements[side].push(elapsed);
    }
    deepStrictEqual(outputs[1], outputs[0]);
  }
  const [a, b] = measurements.map(percentiles);
  process.stdout.write(`${label} p50/p95/p99 ms old ${a}, new ${b}\n`);
}

deepStrictEqual(buildMlDataset(solves, results, event), priorRows.buildMlDataset(solves, results, event));
deepStrictEqual(runBacktest(solves, results, event), priorBacktest.runBacktest(solves, results, event));
compare("six predictors", () => old.compareModels(solves, results, event), () => compareModels(solves, results, event));
compare("feature ablation", () => old.runFeatureAblation(solves, results, event), () => runFeatureAblation(solves, results, event));
