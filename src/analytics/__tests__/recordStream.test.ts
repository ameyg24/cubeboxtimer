import { expect, it } from "vitest";
import { history } from "../../../scripts/rollingData";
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
