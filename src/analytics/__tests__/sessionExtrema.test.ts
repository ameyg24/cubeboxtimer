import { expect, it, vi } from "vitest";
import { history } from "../../../scripts/rollingData";
import { bestAverageOfN, worstAverageOfN } from "../averages";
import { sessionExtremaWasm } from "../rollingWasm";
import { computeSessionStats } from "../sessionStats";
import type { Solve } from "../types";

function reference(solves: Solve[]) {
  return {
    bestAo5: bestAverageOfN(solves, 5),
    worstAo5: worstAverageOfN(solves, 5),
    bestAo12: bestAverageOfN(solves, 12),
  };
}

it.each([0, 4, 5, 11, 12, 255, 256, 257, 25000])("matches all sorted extrema at length %i", n => {
  const solves = history(n);
  expect(sessionExtremaWasm(solves)).toEqual(reference(solves));
});

it("uses the reference path when linear memory cannot be reserved", () => {
  const solves = history(300);
  const instance = vi.spyOn(WebAssembly, "Instance").mockImplementation(() => {
    throw new RangeError("no memory");
  });
  try {
    expect(sessionExtremaWasm(solves)).toBeNull();
  } finally {
    instance.mockRestore();
  }
  expect(sessionExtremaWasm(solves)).toEqual(reference(solves));
});

it("discards prior extrema when the next session has only DNF windows", () => {
  const zero = Array(300).fill({ millis: 0 });
  const invalid = Array(300).fill({ millis: 0, penalty: "DNF" });
  for (const solves of [zero, invalid, zero]) {
    expect(sessionExtremaWasm(solves)).toEqual(reference(solves));
  }
});

it("keeps unsigned times, +2 ties and long DNF runs in the correct order", () => {
  const values = [0, 2000, 0x80000000, 0xffffffff - 2001, 0x7fffffff];
  const solves: Solve[] = Array.from({ length: 1024 }, (_, i) => ({
    millis: values[i % values.length],
    penalty: i % 81 < 15 ? "DNF" : i % 3 === 0 ? "+2" : null,
  }));
  expect(sessionExtremaWasm(solves)).toEqual(reference(solves));
});

it.each([0.5, -1, 0xffffffff, Infinity, NaN])("rejects a late %s without truncating history", millis => {
  const solves = history(300);
  solves[280] = { millis };
  for (let i = 281; i < solves.length; ++i) solves[i] = { millis: 1 };
  expect(sessionExtremaWasm(solves)).toBeNull();
  expect(computeSessionStats(solves)).toMatchObject(reference(solves));
});

it("retains session extrema when compilation is blocked", async () => {
  vi.resetModules();
  vi.stubGlobal("WebAssembly", undefined);
  try {
    const { computeSessionStats: compute } = await import("../sessionStats");
    const solves = history(300);
    expect(compute(solves)).toMatchObject(reference(solves));
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
