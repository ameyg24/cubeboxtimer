import bytes from "./rollingBytes";
import type { AverageResult, Solve } from "./types";

export interface RollingKernel {
  reset(width: number): number;
  push(millis: number, penalty: number): number;
}

let moduleCache: WebAssembly.Module | null | undefined;

function compile() {
  if (moduleCache === undefined) {
    try {
      moduleCache = new WebAssembly.Module(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
    } catch {
      // Some browsers and CSP policies disable WebAssembly compilation.
      moduleCache = null;
    }
  }
  return moduleCache;
}

// Each stream owns mutable C++ state. Only immutable compiled code is shared.
export function createRollingKernel(width: number): RollingKernel | null {
  if (!Number.isInteger(width) || width < 3 || width > 100) return null;
  const compiled = compile();
  if (!compiled) return null;
  const kernel = new WebAssembly.Instance(compiled).exports as unknown as RollingKernel;
  return kernel.reset(width) ? kernel : null;
}

// Avoid i32 coercion of fractions or out-of-range timestamps. Negative
// return values distinguish warmup (-1), DNF (-2) and rejected input (-3).
export function canStream(millis: number): boolean {
  return Number.isInteger(millis) && millis >= 0 && millis <= 0xffffffff - 2001;
}

export function penaltyCode(penalty: Solve["penalty"]): number {
  return penalty === "DNF" ? 2 : penalty === "+2" ? 1 : 0;
}

export function rollingWasm(solves: Solve[], width: number): AverageResult[] | null {
  const kernel = createRollingKernel(width);
  if (!kernel) return null;
  const results = new Array<AverageResult>(solves.length);
  for (let i = 0; i < solves.length; i++) {
    const { millis, penalty } = solves[i];
    if (!canStream(millis)) return null;
    const value = kernel.push(millis, penaltyCode(penalty));
    if (value === -3) return null;
    results[i] = value === -1 ? { status: "insufficient" }
      : value === -2 ? { status: "dnf" }
      : { status: "ok", valueMs: value };
  }
  return results;
}
