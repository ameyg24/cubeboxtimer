import { expect, it } from "vitest";
import { applyPatch, changedRange, datasetMessage } from "../datasetPatch";
import type { WorkerDataset } from "../protocol";

const event = "3x3x3";
const row = (id: string) => ({ id, cubeDimension: event, millis: 12000 });
const a = row("a"), b = row("b"), c = row("c");
function snapshot(rows: WorkerDataset["solvesByEvent"][string]): WorkerDataset {
  return { solvesByEvent: { [event]: rows }, competitions: [] };
}

it("sends just the appended solve, ignoring a fresh array of unchanged rows", () => {
  const initial = snapshot([a, b]);
  const message = datasetMessage(initial, {
    ...initial, solvesByEvent: { [event]: [a, b, c] },
  }, 2);
  expect(message).toMatchObject({
    type: "patch", baseVersion: 1, datasetVersion: 2,
    changes: [{ event, start: 2, remove: 0, insert: [c] }],
  });
  expect(message).not.toHaveProperty("competitions");
  expect(changedRange(event, [a, b], [a, b])).toBeNull();
});

it("preserves an untouched suffix on middle insertions and deletions", () => {
  expect(changedRange(event, [a, c], [a, b, c])).toEqual({ event, start: 1, remove: 0, insert: [b] });
  expect(changedRange(event, [a, b, c], [a, c])).toEqual({ event, start: 1, remove: 1, insert: [] });
});
