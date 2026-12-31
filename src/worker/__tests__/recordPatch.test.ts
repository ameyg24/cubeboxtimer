import { expect, it } from "vitest";
import { MAX_PATCH_ROWS } from "../datasetPatch";
import { advancePlan, chronologicalAppend, type RecordPlan } from "../recordPatch";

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

it("rejects unsupported milliseconds inside otherwise chronological batches", () => {
  const change = insert(10, 11, 12, 13);
  for (const millis of [-1, NaN, Infinity, 10.5, 0xffffffff - 2000]) {
    change.insert[1].millis = millis;
    expect(chronologicalAppend(change, 10, 10)).toBeNull();
  }
  change.insert[1].millis = 0xffffffff - 2001;
  expect(chronologicalAppend(change, 10, 10)).toEqual(change.insert);
});

it("does not treat a replacement or deletion as an append", () => {
  for (const change of [insert(9, 12), insert(9)]) {
    expect(chronologicalAppend({ ...change, remove: 1 }, 10, 10)).toBeNull();
  }
});

it("uses the old logical length after the owned buffer has already grown", () => {
  const previous = insert(0, 1, 2, 3).insert;
  const rows = previous.slice();
  const plan: RecordPlan = { rows, prefix: 3, ordered: true, pending: [] };
  for (const time of [3, 4, 4]) {
    const change = insert(rows.length, time);
    rows.push(...change.insert);
    expect(advancePlan(plan, change, rows, previous)).toBe(true);
  }
  expect(plan.ordered).toBe(true);
  expect(plan.pending.map(row => row.localCreatedAt)).toEqual([3, 4, 4]);
});

it("rejects a length mismatch before changing either pending or committed positions", () => {
  const rows = insert(0, 1, 2, 3).insert;
  const plan: RecordPlan = { rows, prefix: 2, ordered: true, pending: rows.slice(2) };
  const snapshot = structuredClone(plan);
  expect(advancePlan(plan, insert(3, 4), rows, rows.slice(0, 2))).toBe(false);
  expect(plan).toStrictEqual(snapshot);
});

it("truncates a queued suffix through the committed boundary after shrinking in place", () => {
  const rows = insert(0, 1, 2, 3, 4, 5).insert;
  const previous = rows.slice(0, 3);
  const plan: RecordPlan = { rows, prefix: 3, ordered: true, pending: rows.slice(3) };
  const change = { ...insert(2, 2), remove: 3 };
  rows.splice(change.start, change.remove, ...change.insert);
  expect(advancePlan(plan, change, rows, previous)).toBe(true);
  expect(plan.prefix).toBe(2);
  expect(plan.pending).toEqual(change.insert);
  expect(plan.ordered).toBe(true);
});

it("rewinds the chronological end instead of the physical splice index", () => {
  const previous = insert(0, 1, 2, 3, 4).insert;
  const rows = [previous[2], previous[3], previous[0], previous[1]];
  const plan: RecordPlan = { rows, prefix: 4, ordered: false, pending: [] };
  const change = { ...insert(1, 4), remove: 1 };
  const [removed] = rows.splice(1, 1, ...change.insert);
  expect(advancePlan(plan, change, rows, previous, removed)).toBe(true);
  expect(plan.prefix).toBe(3);
  expect(plan.pending).toStrictEqual(change.insert);
  expect(plan.ordered).toBe(false);
});

it("uses the logical maximum after successive undos without a query", () => {
  const previous = insert(0, 1, 2, 3, 4, 5).insert;
  const rows = [previous[2], previous[3], previous[4], previous[0], previous[1]];
  const plan: RecordPlan = { rows, prefix: 5, ordered: false, pending: [] };
  for (const index of [2, 1, 0]) {
    const [removed] = rows.splice(index, 1);
    const change = { ...insert(index), remove: 1 };
    expect(advancePlan(plan, change, rows, previous, removed)).toBe(true);
    expect(plan.prefix).toBe(rows.length);
    expect(plan.pending).toEqual([]);
  }
  expect(previous).toHaveLength(5);
});

it("rejects ambiguous, absent and stale displaced timestamps without consuming the queue", () => {
  for (const removed of [undefined, {}, { localCreatedAt: 3 }, { localCreatedAt: NaN }]) {
    const previous = insert(0, 1, 2, 3).insert;
    const pending = insert(0, 4).insert;
    const rows = [...pending, ...previous];
    const plan: RecordPlan = { rows, ordered: false, prefix: 3, pending };
    const snapshot = structuredClone(plan);
    expect(advancePlan(plan, { ...insert(0), remove: 1 }, previous, previous, removed)).toBe(false);
    expect(plan).toStrictEqual(snapshot);
  }
});

it.each([0, 1, 2])("removes the earlier maximum across %i pending rows", queued => {
  const all = insert(0, 1, 2, 4, 4).insert;
  const rows = [all[2], all[3], all[0], all[1]];
  const previous = all.slice(0, 4 - queued);
  const plan: RecordPlan = { rows, ordered: false, prefix: previous.length, pending: all.slice(previous.length) };
  expect(advancePlan(plan, { ...insert(0), remove: 1 }, rows.slice(1), previous, rows[0])).toBe(true);
  expect(plan.prefix).toBe(2);
  expect(plan.pending).toHaveLength(1);
  expect(plan.pending[0]).toBe(rows[1]);
});

it("requires the replacement batch to follow the retained boundary before committing", () => {
  const previous = insert(0, 1, 2, 3).insert;
  const pending = insert(0, 4, 5).insert;
  const rows = [...pending, ...previous];
  const plan: RecordPlan = { rows, ordered: false, prefix: 3, pending };
  const snapshot = structuredClone(plan);
  for (const times of [[3], [4], [6, 5], [6, Infinity], [6, NaN]]) {
    const change = { ...insert(1, ...times), remove: 1 };
    const next = [rows[0], ...change.insert, ...previous];
    expect(advancePlan(plan, change, next, previous, rows[1])).toBe(false);
    expect(plan).toStrictEqual(snapshot);
  }
  const change = { ...insert(1, 6, 6), remove: 1 };
  expect(advancePlan(plan, change, [rows[0], ...change.insert, ...previous], previous, rows[1])).toBe(true);
  expect(plan.pending.map(row => row.localCreatedAt)).toEqual([4, 6, 6]);
});

it("does not consume queued history when removing more than one interleaved row", () => {
  const previous = insert(0, 1, 2, 3, 4).insert;
  const rows = [previous[3], previous[2], previous[0], previous[1]];
  const plan: RecordPlan = { rows, prefix: 4, ordered: false, pending: [] };
  const snapshot = structuredClone(plan);
  const change = { ...insert(0), remove: 2 };
  expect(advancePlan(plan, change, rows.slice(2), previous, rows[0])).toBe(false);
  expect(plan).toStrictEqual(snapshot);
});

it("treats an absent timestamp as zero when all other timestamps are negative", () => {
  const previous = insert(0, -3, -2, -1, 0).insert;
  const rows = [previous[3], ...previous.slice(0, 3)];
  const plan: RecordPlan = { rows, ordered: false, prefix: 4, pending: [] };
  const next = rows.slice(1);
  expect(advancePlan(plan, { ...insert(0), remove: 1 }, next, previous, {})).toBe(true);
  expect(plan.prefix).toBe(3);
});

it.each([0, 1, 2, 3])("replays a tied insertion at offset %i before all later ties", start => {
  const previous = insert(0, 1, 2, 4, 4, 4).insert;
  const rows = previous.slice(2).concat(previous.slice(0, 2));
  const plan: RecordPlan = { rows, prefix: 5, pending: [], ordered: false };
  const change = insert(start, 4, 4);
  const next = rows.slice();
  next.splice(start, 0, ...change.insert);
  expect(advancePlan(plan, change, next, previous)).toBe(true);
  expect(plan.prefix).toBe(2 + start);
  const expected = change.insert.concat(rows.slice(start, 3));
  expect(plan.pending).toHaveLength(expected.length);
  expected.forEach((row, i) => expect(plan.pending[i]).toBe(row));
  expect(plan.ordered).toBe(false);
});

it("leaves the queue intact when another maximum lies beyond a gap", () => {
  const previous = insert(0, 1, 2, 3, 4).insert;
  const pending = insert(0, 4, 4).insert;
  const rows = [previous[3], ...previous.slice(0, 3), ...pending];
  const plan: RecordPlan = { rows, prefix: 4, pending, ordered: false };
  const snapshot = structuredClone(plan);
  for (const start of [0, 2, 4]) {
    const next = rows.slice();
    const change = insert(start, 4);
    next.splice(start, 0, ...change.insert);
    expect(advancePlan(plan, change, next, previous)).toBe(false);
    expect(plan).toStrictEqual(snapshot);
  }
});

it("rejects an out-of-order or unsupported tied batch before truncating pending rows", () => {
  const previous = insert(0, 1, 2).insert;
  const pending = insert(0, 4, 4).insert;
  const rows = [...pending, ...previous];
  const plan: RecordPlan = { rows, prefix: 2, pending, ordered: false };
  const snapshot = structuredClone(plan);
  const unsupported = insert(1, 4, 4);
  unsupported.insert[1].millis = 0.5;
  for (const change of [unsupported, insert(1, 4, 3), insert(1, 4, 5), insert(1, 4, NaN)]) {
    const next = rows.slice();
    next.splice(1, 0, ...change.insert);
    expect(advancePlan(plan, change, next, previous)).toBe(false);
    expect(plan).toStrictEqual(snapshot);
  }
  const valid = insert(2, 4, 5);
  const next = [...pending, ...valid.insert, ...previous];
  expect(advancePlan(plan, valid, next, previous)).toBe(true);
  expect(plan.pending.map(s => s.localCreatedAt)).toEqual([4, 4, 4, 5]);
});

it.each([MAX_PATCH_ROWS, MAX_PATCH_ROWS + 1])("bounds the search across %i tied rows", n => {
  const previous = insert(0, 1, ...Array(n).fill(2)).insert;
  const rows = previous.slice(1).concat(previous[0]);
  const plan: RecordPlan = { rows, prefix: previous.length, pending: [], ordered: false };
  const change = { ...insert(n - 1, 2), remove: 1 };
  const next = rows.slice();
  next[n - 1] = change.insert[0];
  expect(advancePlan(plan, change, next, previous, rows[n - 1])).toBe(n === MAX_PATCH_ROWS);
  expect(plan.pending.length).toBe(n === MAX_PATCH_ROWS ? 1 : 0);
});

it("charges retained pending ties and replayed followers against the same budget", () => {
  const previous = insert(0, 1, 2).insert;
  const pending = insert(0, ...Array(MAX_PATCH_ROWS).fill(4)).insert;
  const rows = [...pending, ...previous];
  const plan: RecordPlan = { rows, prefix: 2, pending, ordered: false };
  const change = insert(512, 4);
  const next = rows.slice();
  next.splice(512, 0, ...change.insert);
  expect(advancePlan(plan, change, next, previous)).toBe(false);
  expect(plan.pending).toHaveLength(MAX_PATCH_ROWS);
  expect(plan.rows).toBe(rows);
  next.splice(513, 1);
  expect(advancePlan(plan, { ...change, remove: 1 }, next, previous, rows[512])).toBe(true);
  expect(plan.pending[512]).toBe(change.insert[0]);
  expect(plan.pending[513]).toBe(rows[513]);
});

it("matches stable sorting across all five-row timestamp layouts and pending splits", () => {
  for (let mask = 0; mask < 32; mask++) {
    const times = Array.from({ length: 5 }, (_, i) => (mask >> i) & 1);
    const rows = insert(0, ...times).insert;
    const sorted = rows.slice().sort((a, b) => a.localCreatedAt - b.localCreatedAt);
    for (let start = 0; start <= rows.length; start++) {
      for (const remove of start === rows.length ? [0] : [0, 1]) {
        for (const batch of [[], [1], [1, 1], [1, 2], [0]]) {
          if (!remove && !batch.length) continue;
          const change = { ...insert(start, ...batch), remove };
          const next = rows.slice();
          const [removed] = next.splice(start, remove, ...change.insert);
          const expected = next.slice().sort((a, b) => a.localCreatedAt - b.localCreatedAt);
          for (let prefix = 0; prefix <= sorted.length; prefix++) {
            const previous = sorted.slice(0, prefix);
            const plan = { rows, prefix, ordered: false, pending: sorted.slice(prefix) };
            if (!advancePlan(plan, change, next, previous, removed)) continue;
            const actual = previous.slice(0, plan.prefix).concat(plan.pending);
            if (actual.length !== expected.length || actual.some((r, i) => r !== expected[i])) {
              throw Error(JSON.stringify({ mask, start, remove, batch, prefix }));
            }
          }
        }
      }
    }
  }
});

it("preserves object order when a recent edit crosses any pending boundary", () => {
  const rows = insert(0, 4, 5, 6, 1, 2, 3).insert;
  const sorted = rows.slice(3).concat(rows.slice(0, 3));
  for (const times of [[], [4]]) {
    const change = { ...insert(0, ...times), remove: 1 };
    const next = [...change.insert, ...rows.slice(1)];
    const expected = [...sorted.slice(0, 3), ...change.insert, ...sorted.slice(4)];
    for (let prefix = 0; prefix <= sorted.length; prefix++) {
      const pending = sorted.slice(prefix);
      const plan = { rows, prefix, pending, ordered: false };
      // Poison the obsolete part of the last committed version.
      const previous = sorted.slice(0, prefix).concat(insert(0, 7, 8, 9).insert);
      expect(advancePlan(plan, change, next, previous, rows[0])).toBe(true);
      expect(plan.pending).toBe(pending);
      expect(plan.rows).toBe(next);
      const actual = previous.slice(0, plan.prefix).concat(pending);
      expect(actual).toHaveLength(expected.length);
      expected.forEach((row, i) => expect(actual[i]).toBe(row));
    }
  }
});

it.each([true, false])("limits recent repair to the replay budget (ordered %s)", ordered => {
  const previous = insert(0, ...Array.from({ length: MAX_PATCH_ROWS + 1 }, (_, i) => i)).insert;
  const rows = ordered ? previous.slice() : previous.slice(1).concat(previous[0]);
  const plan: RecordPlan = { rows, prefix: previous.length, pending: [], ordered };
  for (const time of [0, 1]) {
    const start = rows.indexOf(previous[time]);
    const change = { ...insert(start, time), remove: 1 };
    const next = rows.slice();
    next[start] = change.insert[0];
    expect(advancePlan(plan, change, next, previous, rows[start])).toBe(time === 1);
    expect(plan.prefix).toBe(time ? 1 : previous.length);
    expect(plan.pending).toHaveLength(time ? MAX_PATCH_ROWS : 0);
  }
});

it("rejects an ambiguous timestamp with a twin just outside the search range", () => {
  const previous = insert(0, 1, ...Array.from({ length: MAX_PATCH_ROWS }, (_, i) => i + 1)).insert;
  const rows = previous.slice(1).concat(previous[0]);
  const plan = { rows, prefix: previous.length - 2, ordered: false, pending: previous.slice(-2) };
  const snapshot = structuredClone(plan);
  const change = { ...insert(0), remove: 1 };
  expect(advancePlan(plan, change, rows.slice(1), previous, rows[0])).toBe(false);
  expect(plan).toStrictEqual(snapshot);
});

it("leaves queued work intact for unsupported recent replacements", () => {
  const rows = insert(0, 3, 4, 5, 1, 2).insert;
  const previous = rows.slice(3).concat(rows[0]);
  const plan = { rows, prefix: 3, ordered: false, pending: rows.slice(1, 3) };
  const snapshot = structuredClone(plan);
  const fractional = insert(0, 3);
  fractional.insert[0].millis = 1.25;
  for (const patch of [fractional, insert(0, 2), insert(0, 3, 3)]) {
    const next = [...patch.insert, ...rows.slice(1)];
    expect(advancePlan(plan, { ...patch, remove: 1 }, next, previous, rows[0])).toBe(false);
    expect(plan).toStrictEqual(snapshot);
  }
});

it("locates each earlier tie across all committed and pending splits", () => {
  const rows = insert(0, 3, 3, 3, 1, 4, 2).insert;
  const sorted = rows.slice().sort((a, b) => a.localCreatedAt - b.localCreatedAt);
  for (const start of [0, 1, 2]) {
    for (const times of [[], [3]]) {
      const change = { ...insert(start, ...times), remove: 1 };
      const next = rows.slice();
      const [removed] = next.splice(start, 1, ...change.insert);
      const expected = next.slice().sort((a, b) => a.localCreatedAt - b.localCreatedAt);
      for (let prefix = 0; prefix <= sorted.length; prefix++) {
        const pending = sorted.slice(prefix);
        const previous = sorted.slice(0, prefix).concat(insert(0, 8, 9).insert);
        const plan = { rows, ordered: false, prefix, pending };
        expect(advancePlan(plan, change, next, previous, removed)).toBe(true);
        expect(plan.prefix).toBe(Math.min(prefix, 2 + start));
        const actual = previous.slice(0, plan.prefix).concat(plan.pending);
        expect(actual).toHaveLength(expected.length);
        expected.forEach((row, i) => expect(actual[i]).toBe(row));
      }
    }
  }
});

it("rejects partial neighbor matches on either side of a separated earlier group", () => {
  const rows = insert(0, 3, 3, 2, 3, 3, 1, 4).insert;
  const sorted = rows.slice().sort((a, b) => a.localCreatedAt - b.localCreatedAt);
  for (const start of [0, 1, 3, 4]) {
    for (const times of [[], [3]]) {
      const change = { ...insert(start, ...times), remove: 1 };
      const next = rows.slice();
      const [removed] = next.splice(start, 1, ...change.insert);
      const plan = { rows: next, ordered: false, prefix: 4, pending: sorted.slice(4) };
      const snapshot = structuredClone(plan);
      expect(advancePlan(plan, change, next, sorted, removed)).toBe(false);
      expect(plan).toStrictEqual(snapshot);
    }
  }
});

it.each([0, 1])("checks the first tie against the replay limit with %i excess rows", excess => {
  const rows = insert(0, 2, 2, ...Array(MAX_PATCH_ROWS - 2 + excess).fill(3), 1).insert;
  const previous = [rows[rows.length - 1], ...rows.slice(0, -1)];
  const plan: RecordPlan = { rows, ordered: false, prefix: rows.length, pending: [] };
  const change = { ...insert(1, 2), remove: 1 };
  const next = rows.slice();
  next[1] = change.insert[0];
  expect(advancePlan(plan, change, next, previous, rows[1])).toBe(excess === 0);
  expect(plan.prefix).toBe(excess ? rows.length : 2);
  expect(plan.pending).toHaveLength(excess ? 0 : MAX_PATCH_ROWS - 1);
});
