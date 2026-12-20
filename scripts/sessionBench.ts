import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { computeSessionStats } from "../src/analytics/sessionStats";
import bytes from "../src/analytics/rollingBytes";
import { sessionExtremaWasm } from "../src/analytics/rollingWasm";
import { computeDailyStats } from "../src/worker/dashboardStats";
import { history } from "./rollingData";

const root = process.env.SESSION_BASELINE;
if (!root) throw new Error("Run npm run benchmark:session");
const previous: typeof import("../src/analytics/sessionStats") = await import(`${root}/analytics/sessionStats.ts`);
const averages: typeof import("../src/analytics/averages") = await import(`${root}/analytics/averages.ts`);
const worker: typeof import("../src/worker/dashboardStats") = await import(`${root}/worker/dashboardStats.ts`);

function footprint(text: string) {
  const code = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const instance = new WebAssembly.Instance(new WebAssembly.Module(code));
  const memory = instance.exports.memory as WebAssembly.Memory;
  return `${code.byteLength}/${memory.buffer.byteLength}`;
}

const oldBytes = (await import(`${root}/analytics/rollingBytes.ts`)).default;
process.stdout.write(`module/initial linear bytes: old ${footprint(oldBytes)}, new ${footprint(bytes)}\n`);

function percentiles(samples: number[]) {
  samples.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(p => samples[Math.ceil(p * samples.length) - 1].toFixed(3)).join("/");
}

function compare(label: string, before: () => unknown, after: () => unknown) {
  const samples: number[][] = [[], []];
  const run = [before, after];
  const results = [];
  for (let round = 0; round < 106; ++round) {
    for (const side of round % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      results[side] = run[side]();
      const elapsed = performance.now() - start;
      if (round >= 5) samples[side].push(elapsed);
    }
    deepStrictEqual(results[1], results[0]);
  }
  process.stdout.write(`${label} ms p50/p95/p99: old ${percentiles(samples[0])}, new ${percentiles(samples[1])}\n`);
}

const data = history(100000).map((solve, i) => ({
  ...solve, id: String(i), cubeDimension: "3x3x3",
  localCreatedAt: Date.UTC(2025, 0, 1) + i * 864000,
}));
for (const n of [255, 256, 25000, 100000]) {
  const input = data.slice(0, n);
  compare(`session ${n}`, () => previous.computeSessionStats(input), () => computeSessionStats(input));
}

const solves = data.slice(0, 25000);
compare("extrema 25000", () => ({
  bestAo5: averages.bestAverageOfN(solves, 5),
  worstAo5: averages.worstAverageOfN(solves, 5),
  bestAo12: averages.bestAverageOfN(solves, 12),
}), () => sessionExtremaWasm(solves));
compare("daily 25000", () => worker.computeDailyStats(solves, 0), () => computeDailyStats(solves, 0));
