import type { Solve } from "../src/analytics/types";

export function history(count: number): Solve[] {
  let seed = 42;
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 8;
  }
  return Array.from({ length: count }, () => {
    const p = next() % 100;
    return { millis: 8000 + next() % 16000, penalty: p < 3 ? "DNF" : p < 10 ? "+2" : null };
  });
}
