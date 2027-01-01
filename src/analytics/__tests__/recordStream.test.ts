import { expect, it, vi } from "vitest";
import { history } from "../../../scripts/rollingData";
import * as wasm from "../rollingWasm";
import { createRecordStream } from "../recordStream";
import { computeRecordHistory } from "../records";

const solves = history(320).map((s, i) => ({ ...s, id: String(i), localCreatedAt: i }));

it("matches warmup and simultaneous records across the four window boundaries", () => {
  const stream = createRecordStream()!;
  // The reference stays below the Wasm dispatch threshold for this test.
  const improving = solves.slice(0, 120).map((s, i) => ({
    ...s, millis: 20000 - i, penalty: null,
  }));
  for (let i = 0; i < improving.length; i++) {
    stream.push(improving[i]);
    if ([0, 3, 4, 10, 11, 48, 49, 98, 99, 119].includes(i)) {
      expect(stream.snapshot()).toEqual(computeRecordHistory(improving.slice(0, i + 1)));
    }
  }
});

it.each([0, 1, 4, 11, 49, 99, 100, 219])("replays a changed suffix from index %i", index => {
  const stream = createRecordStream()!;
  solves.forEach(s => stream.push(s));
  const prefix = solves.slice(0, index);
  stream.rewind(prefix);
  expect(stream.snapshot()).toEqual(computeRecordHistory(prefix));
  const suffix = solves.slice(index, index + 110).map((s, i) => ({
    ...s, millis: 4000 - i, penalty: i % 19 === 0 ? "DNF" as const : null,
  }));
  suffix.forEach(s => stream.push(s));
  expect(stream.snapshot()).toEqual(computeRecordHistory([...prefix, ...suffix]));
});

it("isolates timeline events, current marks and earlier snapshots", () => {
  const stream = createRecordStream()!;
  solves.slice(0, 200).forEach(s => stream.push(s));
  const old = stream.snapshot();
  const changed = stream.snapshot();
  changed.history[0].solveId = "mutated";
  changed.currentRecords.single!.valueMs = -1;
  expect(stream.snapshot()).toEqual(old);
  stream.push({ id: "fast", millis: 1 });
  expect(old).toEqual(computeRecordHistory(solves.slice(0, 200)));
  expect(stream.snapshot().currentRecords.single?.valueMs).toBe(1);
});

it("keeps interleaved streams independent", () => {
  const a = createRecordStream()!, b = createRecordStream()!;
  const disqualified = solves.map(s => ({ ...s, penalty: "DNF" as const }));
  solves.forEach((s, i) => {
    a.push(s);
    b.push(disqualified[i]);
  });
  expect(a.snapshot()).toEqual(computeRecordHistory(solves));
  expect(b.snapshot()).toEqual(computeRecordHistory(disqualified));
});

it("drops removed thresholds even when replacement averages lose to deleted records", () => {
  const stream = createRecordStream()!;
  const flat = (millis: number) => solves.slice(0, 120).map(s => ({ ...s, millis, penalty: null }));
  const retained = flat(20000);
  retained.forEach(s => stream.push(s));
  flat(1000).forEach(s => stream.push(s));
  stream.rewind(retained);
  const replacement = flat(9000);
  replacement.forEach(s => stream.push(s));
  const result = stream.snapshot();
  expect(result).toEqual(computeRecordHistory([...retained, ...replacement]));
  expect(result.currentRecords.ao100?.valueMs).toBe(9000);
});

it("keeps a zero record across rewind while rebuilding still-incomplete larger windows", () => {
  const stream = createRecordStream()!;
  const zero = solves.slice(0, 12).map(s => ({ ...s, millis: 0, penalty: null }));
  const later = solves.slice(12, 120).map(s => ({ ...s, millis: 15000, penalty: null }));
  [...zero, ...later].forEach(s => stream.push(s));
  stream.rewind(zero);
  later.forEach(s => stream.push(s));
  expect(stream.snapshot()).toEqual(computeRecordHistory([...zero, ...later]));
  expect(stream.snapshot().currentRecords.ao12?.valueMs).toBe(0);
});

it("restores windows with no valid prior averages after an all-DNF prefix", () => {
  const stream = createRecordStream()!;
  const prefix = solves.slice(0, 100).map(s => ({ ...s, penalty: "DNF" as const }));
  [...prefix, ...solves].forEach(s => stream.push(s));
  stream.rewind(prefix);
  expect(stream.snapshot().history).toHaveLength(0);
  const suffix = solves.slice(0, 110).map(s => ({ ...s, penalty: "+2" as const }));
  suffix.forEach(s => stream.push(s));
  expect(stream.snapshot()).toEqual(computeRecordHistory([...prefix, ...suffix]));
});

it("reads each improved mark once and skips getters on all other arrivals", () => {
  const kernel = wasm.createRecordKernel()!;
  const read = vi.fn(kernel.recordBest);
  const factory = vi.spyOn(wasm, "createRecordKernel").mockReturnValue({
    pushRecords: kernel.pushRecords, resetRecords: kernel.resetRecords,
    seedRecords: kernel.seedRecords, recordBest: read,
  });
  try {
    const stream = createRecordStream()!;
    const flat = solves.map(s => ({ ...s, millis: 12000, penalty: null }));
    flat.forEach(s => stream.push(s));
    expect(factory).toHaveBeenCalledTimes(1);
    expect(read.mock.calls).toEqual([[0], [1], [2], [3]]);
    read.mockClear();
    stream.rewind(flat.slice(0, 200));
    flat.slice(200).forEach(s => stream.push(s));
    expect(read).not.toHaveBeenCalled();
    expect(factory).toHaveBeenCalledTimes(1);
  } finally {
    factory.mockRestore();
  }
});

it("does not publish a single or advance record positions on rejected input", () => {
  const stream = createRecordStream()!;
  const prefix = solves.slice(0, 100);
  prefix.forEach(s => stream.push(s));
  const before = stream.snapshot();
  expect(() => stream.push({ id: "invalid", millis: 0xffffffff, penalty: "+2" })).toThrow(RangeError);
  expect(stream.snapshot()).toEqual(before);
  const pb = { id: "best", millis: 1 };
  stream.push(pb);
  expect(stream.snapshot()).toEqual(computeRecordHistory([...prefix, pb]));
  stream.rewind(prefix);
  expect(stream.snapshot()).toEqual(before);
});

it("keeps retained marks exact through repeated corrections of the same solve", () => {
  const stream = createRecordStream()!;
  const prefix = solves.slice(0, 150).map((s, i) => ({
    ...s, id: "same", localCreatedAt: 1, millis: 10000 - i, penalty: null,
  }));
  prefix.forEach(s => stream.push(s));
  const retained = stream.snapshot();
  for (const penalty of [null, "+2", "DNF", null] as const) {
    const next = { ...prefix[0], millis: 1, penalty };
    stream.push(next);
    expect(stream.snapshot()).toEqual(computeRecordHistory([...prefix, next]));
    stream.rewind(prefix);
    expect(stream.snapshot()).toEqual(retained);
  }
});

it.each([false, true])("limits a record-neutral edit to affected endings (delete %s)", deleted => {
  const kernel = wasm.createRecordKernel()!;
  const pushRecords = vi.fn(kernel.pushRecords);
  const factory = vi.spyOn(wasm, "createRecordKernel").mockReturnValue({
    pushRecords, seedRecords: kernel.seedRecords, resetRecords: kernel.resetRecords, recordBest: kernel.recordBest,
  });
  try {
    const stream = createRecordStream()!;
    const rows = solves.map(s => ({ ...s, millis: 10000, penalty: null }));
    rows.forEach(s => stream.push(s));
    pushRecords.mockClear();
    if (deleted) rows.splice(125, 1);
    else rows[125] = { ...rows[125], millis: 12000 };
    stream.repair(rows, 125);
    expect(pushRecords).toHaveBeenCalledTimes(deleted ? 99 : 100);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
  } finally {
    factory.mockRestore();
  }
});

it("detects an average first set on the very last affected ending", () => {
  const rows = solves.map((s, i) => ({
    ...s, millis: i < 50 ? 1 : 10000,
    penalty: i < 50 || (i >= 156 && i < 250) ? null : "DNF" as const,
  }));
  const stream = createRecordStream()!;
  rows.forEach(s => stream.push(s));
  expect(stream.snapshot().currentRecords.ao100).toBeNull();
  // Five other DNFs fit the trim only when all 100 rows are present.
  rows[150] = { ...rows[150], penalty: null };
  stream.repair(rows, 150);
  expect(stream.snapshot().currentRecords.ao100?.solveId).toBe("249");
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
  rows[150] = { ...rows[150], penalty: "DNF" };
  stream.repair(rows, 150);
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
});

it("compares a new single with the threshold at the edit even if a later solve is faster", () => {
  const rows = solves.map((s, i) => ({ ...s, millis: i === 280 ? 100 : 10000, penalty: null }));
  const stream = createRecordStream()!;
  rows.forEach(s => stream.push(s));
  const before = stream.snapshot();
  rows[130] = { ...rows[130], millis: 500 };
  stream.repair(rows, 130);
  expect(stream.snapshot().currentRecords.single).toEqual(before.currentRecords.single);
  expect(stream.snapshot().history.filter(e => e.recordType === "single")).toHaveLength(3);
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
  rows.splice(130, 1);
  stream.repair(rows, 130);
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
});

it("shifts later record positions through deletion and restores the correct rewind boundary", () => {
  const rows = solves.map((s, i) => ({ ...s, millis: i === 250 ? 100 : 10000, penalty: null }));
  const stream = createRecordStream()!;
  rows.forEach(s => stream.push(s));
  rows.splice(150, 1);
  stream.repair(rows, 150);
  rows.length = 250;
  stream.rewind(rows);
  expect(stream.snapshot().currentRecords.single?.solveId).toBe("250");
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
  rows.pop();
  stream.rewind(rows);
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
});

it("rejects invalid repair positions and lengths before changing the live stream", () => {
  const stream = createRecordStream()!;
  solves.forEach(s => stream.push(s));
  const expected = stream.snapshot();
  for (const index of [-1, 1.5, NaN, solves.length - 100]) {
    expect(() => stream.repair(solves, index)).toThrow(RangeError);
  }
  expect(() => stream.repair(solves.slice(2), 100)).toThrow(RangeError);
  expect(stream.snapshot()).toStrictEqual(expected);
  stream.push(solves[0]);
  expect(stream.snapshot()).toStrictEqual(computeRecordHistory([...solves, solves[0]]));
});

it("restores all four live windows after a neutral repair followed by faster appends", () => {
  const rows = solves.map((s, i) => ({ ...s, millis: i < 200 ? 20000 : 15000, penalty: null }));
  const stream = createRecordStream()!;
  rows.forEach(row => stream.push(row));
  // A neutral change in the first plateau, followed by the first faster window.
  rows[100] = { ...rows[100], millis: 23000 };
  stream.repair(rows, 100);
  for (let i = 1; i <= 100; ++i) {
    const row = { ...rows[0], id: "append-" + i, millis: 10000, localCreatedAt: 319 + i };
    rows.push(row);
    stream.push(row);
    if ([1, 5, 12, 50, 100].includes(i)) {
      expect(stream.snapshot()).toStrictEqual(computeRecordHistory(rows));
    }
  }
});
