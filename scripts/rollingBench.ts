import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";
import { rollingReference } from "../src/analytics/averages";
import { rollingWasm } from "../src/analytics/rollingWasm";
import { history } from "./rollingData";

const solves = history(100_000);
for (const n of [5, 12, 50, 100]) {
  const runs = [() => rollingReference(solves, n), () => rollingWasm(solves, n)];
  deepStrictEqual(runs[1](), runs[0]());
  const samples: number[][] = [[], []];
  let checksum = 0;
  for (let round = 0; round < 24; round++) {
    for (const i of round % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      const results = runs[i]()!;
      const ns = (performance.now() - start) * 1e6 / solves.length;
      if (round >= 3) samples[i].push(ns);
      const last = results[results.length - 1];
      checksum += last.status === "ok" ? last.valueMs : -1;
    }
  }
  const [ts, wasm] = samples.map(s => s.sort((a,b) => a-b)[10]);
  process.stdout.write(`ao${n} median ns/update: TS ${ts.toFixed(1)}, Wasm ${wasm.toFixed(1)}, ${(ts/wasm).toFixed(2)}x, checksum ${checksum.toFixed(2)}\n`);
}
