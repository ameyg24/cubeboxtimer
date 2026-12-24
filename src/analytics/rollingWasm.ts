import bytes from "./rollingBytes";
import type { AverageResult, Solve } from "./types";

export interface RollingKernel {
  reset(width: number): number;
  push(millis: number, penalty: number): number;
}

export interface RecordKernel {
  resetRecords(five: number, twelve: number, fifty: number, hundred: number): void;
  seedRecords(ms: number, penalty: number, distance: number): number;
  pushRecords(ms: number, penalty: number): number;
  recordBest(index: number): number;
}

interface SessionKernel {
  resetSession(): void;
  pushSession(millis: number, penalty: number): number;
  best5(): number;
  worst5(): number;
  best12(): number;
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
function instantiate() {
  const compiled = compile();
  if (!compiled) return null;
  try {
    return new WebAssembly.Instance(compiled).exports as unknown as RollingKernel & SessionKernel & RecordKernel;
  } catch {
    // A compiled module can still fail to reserve linear memory.
    return null;
  }
}

export function createRecordKernel(): RecordKernel | null {
  const kernel = instantiate();
  if (!kernel) return null;
  kernel.resetRecords(-1, -1, -1, -1);
  return kernel;
}

export function createRollingKernel(width: number): RollingKernel | null {
  if (!Number.isInteger(width) || width < 3 || width > 100) return null;
  const kernel = instantiate();
  return kernel?.reset(width) ? kernel : null;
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

function asExtreme(valueMs: number): AverageResult {
  return valueMs < 0 ? { status: "insufficient" } : { status: "ok", valueMs };
}

// A DNF window never becomes a record. If any solve is unsupported, discard
// the entire partial reduction and let the caller replay in TypeScript.
export function sessionExtremaWasm(solves: Solve[]) {
  const kernel = instantiate();
  if (!kernel) return null;
  kernel.resetSession();
  for (const { millis, penalty } of solves) {
    if (!canStream(millis) || !kernel.pushSession(millis, penaltyCode(penalty))) return null;
  }
  return {
    bestAo5: asExtreme(kernel.best5()),
    worstAo5: asExtreme(kernel.worst5()),
    bestAo12: asExtreme(kernel.best12()),
  };
}
