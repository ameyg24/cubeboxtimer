import { expect, it } from "vitest";
import { chronologicalAppend } from "../recordPatch";

function insert(start: number, ...times: number[]) {
  return {
    event: "A", start, remove: 0,
    insert: times.map(localCreatedAt => ({ id: "same", cubeDimension: "A", millis: 9000, localCreatedAt })),
  };
}

it("allows equal timestamps within a new batch but respects the prior tie order", () => {
  const middle = insert(2, 10, 10);
  expect(chronologicalAppend(middle, 10, 10)).toBeNull();
  expect(chronologicalAppend(middle, 10, 9)).toEqual(middle.insert);
  const tail = insert(10, 10, 10);
  expect(chronologicalAppend(tail, 10, 10)).toEqual(tail.insert);
});

it("validates every timestamp before accepting any part of a batch", () => {
  for (const times of [[9, 11], [11, 13, 12], [11, NaN, 13], [11, Infinity]]) {
    expect(chronologicalAppend(insert(10, ...times), 10, 10)).toBeNull();
  }
});
