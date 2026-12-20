import { deepStrictEqual } from "node:assert";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import bytes from "../src/analytics/rollingBytes";
import { penaltyCode, type RollingKernel } from "../src/analytics/rollingWasm";
import { history } from "./rollingData";

const baseline = "d5b9ac9b58becd372226c87d1a4526d18b47be5c";
const source = execFileSync("git", ["show", baseline + ":src/analytics/rollingBytes.ts"], { encoding: "utf8" });
const encoded = source.match(/export default "([a-zA-Z0-9+/=]+)";/);
if (!encoded) throw new Error("Could not read the baseline WebAssembly module");

function instantiate(text: string): RollingKernel {
  const code = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  return new WebAssembly.Instance(new WebAssembly.Module(code)).exports as unknown as RollingKernel;
}

const previous = instantiate(encoded[1]);
const current = instantiate(bytes);
const data = history(100000);
const times = Uint32Array.from(data, s => s.millis);
const penalties = Uint8Array.from(data, s => penaltyCode(s.penalty));
const a = new Float64Array(data.length), b = new Float64Array(data.length);

function replay(stream: RollingKernel, width: number, out: Float64Array) {
  if (!stream.reset(width)) throw new Error("unsupported window");
  const start = performance.now();
  for (let i = 0; i < times.length; i++) out[i] = stream.push(times[i], penalties[i]);
  return performance.now() - start;
}

function percentiles(samples: number[]) {
  samples.sort((x, y) => x - y);
  return [0.5, 0.95, 0.99].map(p => samples[Math.ceil(p * samples.length) - 1].toFixed(3)).join("/");
}

for (const width of [5, 12, 50, 100]) {
  const before = [], after = [];
  for (let round = 0; round < 106; ++round) {
    let oldTime, newTime;
    if (round % 2) {
      oldTime = replay(previous, width, a);
      newTime = replay(current, width, b);
    } else {
      newTime = replay(current, width, b);
      oldTime = replay(previous, width, a);
    }
    deepStrictEqual(a, b);
    if (round >= 5) {
      before.push(oldTime);
      after.push(newTime);
    }
  }
  process.stdout.write(`ao${width} batch ms p50/p95/p99: old ${percentiles(before)}, new ${percentiles(after)}\n`);
}
