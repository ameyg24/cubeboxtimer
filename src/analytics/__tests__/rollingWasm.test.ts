import { describe, expect, it, vi } from "vitest";
import { history } from "../../../scripts/rollingData";
import { rollingAverageOfN, rollingReference } from "../averages";
import bytes from "../rollingBytes";
import { createRollingKernel, rollingWasm, type RollingKernel } from "../rollingWasm";

describe("C++ rolling averages", () => {
  it.each([5, 12, 50, 100])("matches every seeded ao%i result, including warmup", n => {
    const solves = history(5000);
    const expected = rollingReference(solves, n);
    expect(rollingWasm(solves, n)).toEqual(expected);
    expect(rollingAverageOfN(solves, n)).toEqual(expected);
  });

  it("evicts tied times and crosses the DNF threshold in both directions", () => {
    const solves = [0, 0, 0, 1, 2, 2, 0, 0, 0, 0, 0].map(p => ({
      millis: p === 1 ? 8000 : 10000,
      penalty: p === 1 ? "+2" as const : p === 2 ? "DNF" as const : null,
    }));
    const results = rollingWasm(solves, 5);
    expect(results).toEqual(rollingReference(solves, 5));
    expect(results?.[5].status).toBe("dnf");
    expect(results?.[9]).toEqual({ status: "ok", valueMs: 10000 });
  });

  it("keeps sums above 32 bits exact even at the highest supported +2", () => {
    const solves = Array(500).fill({ millis: 0xffffffff - 2001, penalty: "+2" });
    expect(rollingWasm(solves, 100)).toEqual(rollingReference(solves, 100));
  });

  it.each([-1, 0.25, 0xffffffff, NaN, Infinity])("falls back without coercing %s", millis => {
    const solves = history(300);
    solves[255] = { millis };
    expect(rollingWasm(solves, 12)).toBeNull();
    expect(rollingAverageOfN(solves, 12)).toEqual(rollingReference(solves, 12));
  });

  it("uses the reference path when Wasm compilation is unavailable", async () => {
    vi.resetModules();
    vi.stubGlobal("WebAssembly", undefined);
    try {
      const { rollingAverageOfN: replay } = await import("../averages");
      const solves = history(300);
      expect(replay(solves, 50)).toEqual(rollingReference(solves, 50));
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("keeps experimental widths outside the browser ABI", () => {
    const kernel = createRollingKernel(100)!;
    expect(kernel.reset(101)).toBe(0);
    expect(kernel.push(1000, 0)).toBe(-3);
    expect(createRollingKernel(10000)).toBeNull();
    expect(createRollingKernel(5.5)).toBeNull();
    expect(kernel.reset(5)).toBe(1);
    expect(kernel.push(1000, 0)).toBe(-1);
  });

  it.each([5, 12, 50, 100])("moves extremes in both directions for ao%i", n => {
    const solves = Array.from({ length: 6 * n }, (_, i) => ({
      millis: i < 3 * n ? 5000 + i : 5000 + 6 * n - i,
    }));
    expect(rollingWasm(solves, n)).toEqual(rollingReference(solves, n));
  });

  it("evicts the correct slot after many equal effective times", () => {
    const solves = Array.from({ length: 420 }, (_, i) => ({
      millis: 10000 + (i % 12) * 100 - (i % 2) * 2000,
      penalty: i % 2 ? "+2" as const : null,
    }));
    for (let i = 300; i < solves.length; i++) solves[i].millis += i * 7;
    expect(rollingWasm(solves, 12)).toEqual(rollingReference(solves, 12));
  });

  it("orders both sides of the signed i32 boundary below a DNF", () => {
    const times = [0, 0x80000000, 0x7fffffff, 0xffffffff - 2001, 1, 0x80000001, 0x7ffffffe];
    const solves = Array.from({ length: 300 }, (_, i) => ({
      millis: times[i % times.length],
      penalty: i % 23 === 0 ? "DNF" as const : i % 3 === 0 ? "+2" as const : null,
    }));
    expect(rollingWasm(solves, 50)).toEqual(rollingReference(solves, 50));
  });

  it("restarts warmup after shrinking and growing a wrapped window", () => {
    const kernel = createRollingKernel(100)!;
    for (const n of [100, 5, 50, 12, 100]) {
      expect(kernel.reset(n)).toBe(1);
      const solves = Array.from({ length: n * 2 + 1 }, (_, i) => ({ millis: n * 100 - i }));
      const expected = rollingReference(solves, n).map(r => r.status === "ok" ? r.valueMs : -1);
      expect(solves.map(s => kernel.push(s.millis, 0))).toEqual(expected);
    }
  });
});

it("needs no host imports or linear memory growth during a long replay", () => {
  const module = new WebAssembly.Module(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const kernel = new WebAssembly.Instance(module).exports as unknown as RollingKernel & {
    memory: WebAssembly.Memory;
  };
  const initial = kernel.memory.buffer;
  expect(kernel.reset(100)).toBe(1);
  for (let i = 0; i < 100000; i++) kernel.push(8000 + (i * 91) % 2000, i % 17 ? 0 : 1);
  expect(kernel.memory.buffer).toBe(initial);
});

it("keeps rolling and session state independent without growing shared linear memory", () => {
  const module = new WebAssembly.Module(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
  const kernel = new WebAssembly.Instance(module).exports as unknown as RollingKernel & {
    memory: WebAssembly.Memory;
    resetSession(): void;
    pushSession(ms: number, penalty: number): number;
    best5(): number;
    best12(): number;
  };
  const buffer = kernel.memory.buffer;
  kernel.reset(5);
  for (let i = 0; i < 5; ++i) kernel.push(5000, 0);
  kernel.resetSession();
  for (let i = 0; i < 100000; ++i) kernel.pushSession(8000, 1);
  expect(kernel.push(5000, 0)).toBe(5000);
  kernel.reset(12);
  expect(kernel.best5()).toBe(10000);
  expect(kernel.best12()).toBe(10000);
  expect(kernel.memory.buffer).toBe(buffer);
});

it("limits each worker kernel to a single 64 KiB page", () => {
  const module = new WebAssembly.Module(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
  const memory = new WebAssembly.Instance(module).exports.memory as WebAssembly.Memory;
  expect(memory.buffer.byteLength).toBe(65536);
  expect(() => memory.grow(1)).toThrow(RangeError);
});
