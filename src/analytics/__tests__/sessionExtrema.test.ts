import { expect, it, vi } from "vitest";
import { history } from "../../../scripts/rollingData";
import { bestAverageOfN, worstAverageOfN } from "../averages";
import { sessionExtremaWasm } from "../rollingWasm";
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
