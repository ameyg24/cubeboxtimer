import { expect, it } from "vitest";
import { history } from "../../../scripts/rollingData";
import { rollingReference } from "../averages";
import { AVERAGE_WINDOWS } from "../records";
import { createRecordKernel, penaltyCode } from "../rollingWasm";
import bytes from "../rollingBytes";

it("agrees with independent TypeScript sorting on every mask and threshold", () => {
  const kernel = createRecordKernel()!;
  const solves = history(2000);
  const columns = AVERAGE_WINDOWS.map(({ n }) => rollingReference(solves, n));
  const marks = [-1, -1, -1, -1];
  for (const [i, solve] of solves.entries()) {
    let mask = 0;
    for (const [j, column] of columns.entries()) {
      const value = column[i];
      if (value.status === "ok" && (marks[j] < 0 || value.valueMs < marks[j])) {
        marks[j] = value.valueMs;
        mask |= 1 << j;
      }
    }
    expect(kernel.pushRecords(solve.millis, penaltyCode(solve.penalty))).toBe(mask);
    expect(marks.map((_, j) => kernel.recordBest(j))).toEqual(marks);
  }
});

it("keeps the record, dashboard and generic ABI independent within one page", () => {
  const module = new WebAssembly.Module(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
  const instance = new WebAssembly.Instance(module);
  const api = instance.exports as unknown as NonNullable<ReturnType<typeof createRecordKernel>> & {
    memory: WebAssembly.Memory;
    reset(width: number): void;
    push(ms: number, penalty: number): number;
    resetSession(): void;
    pushSession(ms: number, penalty: number): number;
    best5(): number;
  };
  const buffer = api.memory.buffer;
  api.resetRecords(-1, -1, -1, -1);
  api.reset(5);
  api.resetSession();
  for (let i = 0; i < 100; ++i) {
    api.pushRecords(2000, 0);
    api.pushSession(4000, 0);
    api.push(8000, 0);
  }
  expect(api.recordBest(3)).toBe(2000);
  api.resetRecords(-1, -1, -1, -1);
  expect(api.best5()).toBe(4000);
  expect(api.push(8000, 0)).toBe(8000);
  expect(api.memory.buffer).toBe(buffer);
  expect(buffer.byteLength).toBe(65536);
});

it("does not expose incomplete windows or count tied averages twice", () => {
  const kernel = createRecordKernel()!;
  for (let n = 1; n <= 205; ++n) {
    const index = AVERAGE_WINDOWS.findIndex(w => w.n === n);
    expect(kernel.pushRecords(n % 2 ? 2000 : 0, n % 2 ? 0 : 1)).toBe(index < 0 ? 0 : 1 << index);
  }
  expect(kernel.recordBest(4)).toBe(-1);
  expect(kernel.recordBest(-1)).toBe(-1);
});

it("leaves every window intact when a duration or penalty is rejected", () => {
  const kernel = createRecordKernel()!;
  for (let i = 0; i < 99; ++i) kernel.pushRecords(10, 0);
  expect(kernel.pushRecords(0xffffffff - 2000, 1)).toBe(-1);
  expect(kernel.pushRecords(0, 3)).toBe(-1);
  expect(kernel.pushRecords(10, 0)).toBe(8);
  expect(kernel.recordBest(3)).toBe(10);
});

it("restores fractional marks exactly while seeding only retained inputs", () => {
  const kernel = createRecordKernel()!;
  kernel.resetRecords(0, 2 / 3, 123.125, -1);
  expect(kernel.seedRecords(1, 0, 0)).toBe(0);
  expect(kernel.seedRecords(1, 0, 100)).toBe(0);
  for (let i = 99; i > 0; --i) expect(kernel.seedRecords(5000, 0, i)).toBe(1);
  expect(kernel.pushRecords(5000, 0)).toBe(8);
  expect([0, 1, 2, 3].map(i => kernel.recordBest(i))).toEqual([0, 2 / 3, 123.125, 5000]);
});

it("returns the unavailable signal if an instance cannot reserve memory", () => {
  const original = WebAssembly.Instance;
  try {
    WebAssembly.Instance = new Proxy(original, {
      construct() { throw new RangeError("Cannot allocate linear memory"); },
    });
    expect(createRecordKernel()).toBeNull();
  } finally {
    WebAssembly.Instance = original;
  }
  expect(createRecordKernel()?.recordBest(0)).toBe(-1);
});
