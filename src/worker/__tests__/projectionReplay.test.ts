import { appendSolve, patchSolve, removeSolve } from "../../storage/solveEdits";
import { expect, it, vi } from "vitest";
import * as wasm from "../../analytics/rollingWasm";
import { history } from "../../../scripts/rollingData";
import { computeRecordHistory, toChronological, type TimedSolve } from "../../analytics/records";
import type { PersistedSession, PersistedSolve } from "../../storage/types";
import { createAnalyticsClient } from "../analyticsClient";
import { createWorkerCore } from "../analyticsWorkerCore";
import { datasetMessage } from "../datasetPatch";
import { PROTOCOL_VERSION, type WorkerDataset } from "../protocol";
import { createSessionProjection } from "../sessionProjection";

const event = "3x3x3";
const other = "2x2x2";
const rows = (n: number, time = 0, dimension = event) => history(n).map((solve, i) => ({
  ...solve, id: String(i % 12), localCreatedAt: time + Math.floor(i / 2), cubeDimension: dimension,
}));
const session = (id: string, input: PersistedSolve[]): PersistedSession =>
  ({ id, solves: { [event]: input } });

function replay() {
  const core = createWorkerCore();
  const project = createSessionProjection();
  const competitions: WorkerDataset["competitions"] = [];
  let before: WorkerDataset | null = null;
  let datasetVersion = 0;
  return (sessions: PersistedSession[], dimension = event) => {
    const next = { solvesByEvent: project(sessions), competitions };
    const update = datasetMessage(before, next, ++datasetVersion);
    const ack = core.handle(structuredClone(update));
    expect(ack).toMatchObject({ type: "result", datasetVersion });
    before = next;
    const response = core.handle({
      protocolVersion: PROTOCOL_VERSION, type: "compute", requestId: datasetVersion,
      datasetVersion, event: dimension, nodes: ["recordHistory"], now: 0,
    });
    if (response.type === "error") throw Error(response.error.message);
    const oracle = sessions.flatMap(s => s.solves[dimension] ?? []) as TimedSolve[];
    expect(response.datasetVersion).toBe(datasetVersion);
    expect(response.results.recordHistory).toStrictEqual(computeRecordHistory(toChronological(oracle)));
    return update;
  };
}

it("replays ties after session deletion, reordering, restoration and full reset", () => {
  const check = replay();
  const a = session("a", rows(270));
  const b = session("b", rows(280));
  check([a, b]);
  check([b, a]);
  check([a]);
  check([a, b]);
  check([]);
  check([b]);
});

it("tracks the same event through a seeded sequence of multi-session patches", () => {
  const check = replay();
  let sessions = [session("a", rows(180, 90)), session("b", rows(180))];
  check(sessions);
  for (const [i, solve] of rows(128, 200).entries()) {
    const which = solve.millis % 2;
    const target = sessions[which];
    const next = target.solves[event].slice();
    const at = solve.millis % next.length;
    switch (i % 8) {
      case 0: next.splice(at, 1); break;
      case 1: next[at] = { ...next[at], penalty: "+2" }; break;
      case 2: next.splice(at, 0, { ...solve, localCreatedAt: 15 }); break;
      case 3: next[at] = { ...next[at], reviewed: true }; break;
      case 4: next[next.length - 1] = { ...solve, penalty: "DNF" }; break;
      default: next.push(solve);
    }
    sessions = sessions.map(s => s === target ? session(s.id, next) : s);
    if (i % 17 === 0) sessions = [sessions[1], sessions[0]];
    expect(check(sessions).type).toBe("patch");
  }
});

it("recovers incremental appends after an import exceeds the patch budget", () => {
  const check = replay();
  const a = session("a", rows(300));
  const large = rows(1025, 200);
  check([a]);
  expect(check([a, session("b", large)]).type).toBe("initialize");
  const added = rows(1, 900)[0];
  expect(check([a, session("b", [...large, added])])).toMatchObject({
    type: "patch", changes: [{ event, start: 1325, remove: 0, insert: [added] }],
  });
});

it("keeps a background event edit when switching record streams", () => {
  const check = replay();
  const a = session("a", rows(260));
  const b = { id: "b", solves: { [other]: rows(300, 0, other) } };
  check([a, b]);
  const best = { ...rows(1, 400, other)[0], millis: 1 };
  const edited = { ...b, solves: { [other]: [...b.solves[other], best] } };
  expect(check([a, edited])).toMatchObject({
    type: "patch", changes: [{ event: other, start: 300, insert: [best] }],
  });
  check([a, edited], other);
  check([a, edited]);
});

it("preserves record equivalence when WebAssembly cannot initialize", () => {
  const kernel = vi.spyOn(wasm, "createRecordKernel").mockReturnValue(null);
  try {
    const check = replay();
    const a = session("a", rows(270));
    const b = session("b", rows(40, 300));
    check([a]);
    check([a, b]);
    check([b, a]);
    expect(kernel).toHaveBeenCalled();
  } finally {
    kernel.mockRestore();
  }
});

it("isolates in-flight results while immutable edits queue in the inline worker", async () => {
  const client = createAnalyticsClient();
  const project = createSessionProjection();
  const competitions: WorkerDataset["competitions"] = [];
  function send(input: PersistedSolve[]) {
    client.setDataset({ solvesByEvent: project([session("a", input)]), competitions }, { immutable: true });
  }
  const initial = rows(300);
  send(initial);
  const first = client.compute(["recordHistory"], event, 0);
  const best = { ...rows(1, 400)[0], millis: 1 };
  send([...initial, best]);
  const edited = [...initial, { ...best, penalty: "+2" as const }];
  send(edited);
  const last = client.compute(["recordHistory"], event, 0);
  const [before, after] = await Promise.all([first, last]);
  expect(before.datasetVersion).toBe(1);
  expect(after.datasetVersion).toBe(3);
  expect(before.results.recordHistory).toEqual(computeRecordHistory(initial));
  expect(after.results.recordHistory).toEqual(computeRecordHistory(edited));
});

it("removes rows in two events together when a shared session disappears", () => {
  const check = replay();
  const older = { id: "older", solves: { [event]: rows(260), [other]: rows(270, 0, other) } };
  const recent = { id: "recent", solves: {
    [event]: [{ ...rows(1, 400)[0], millis: 1 }],
    [other]: [{ ...rows(1, 400, other)[0], millis: 2 }],
  } };
  check([older, recent], other);
  const update = check([older], other);
  if (update.type !== "patch") throw Error("Expected a session removal patch");
  expect(update.changes).toHaveLength(2);
  expect(update.changes).toEqual(expect.arrayContaining([
    { event, start: 260, remove: 1, insert: [] },
    { event: other, start: 270, remove: 1, insert: [] },
  ]));
  check([older]);
});

it("replays direct edits, skipped renders and branches from an earlier snapshot", () => {
  const check = replay();
  const initial = rows(320);
  const send = (input: PersistedSolve[]) => check([session("s", input)]);
  send(initial);
  const next = appendSolve(initial, rows(1, 500)[0]);
  send(next);
  const corrected = patchSolve(next, 319, { penalty: "DNF" });
  send(corrected);
  send(removeSolve(corrected, 320));
  const batched = appendSolve(patchSolve(initial, 0, { millis: 1 }), rows(1, 510)[0]);
  expect(send(batched)).toMatchObject({ type: "patch", changes: [{ start: 0, remove: 320 }] });
  send(removeSolve(next, 100));
  send(appendSolve(batched, rows(1, 520)[0]));
});

it("translates single-session edits safely across a merged view and back", () => {
  const check = replay();
  const first = rows(300), otherSession = session("b", rows(120, 200));
  check([session("a", first)]);
  const next = appendSolve(first, rows(1, 180)[0]);
  check([otherSession, session("a", next)]);
  const corrected = patchSolve(next, 20, { millis: 1 });
  expect(check([otherSession, session("a", corrected)])).toMatchObject({
    type: "patch", changes: [{ start: 140, remove: 1 }],
  });
  const shorter = removeSolve(corrected, 20);
  check([session("a", shorter)]);
  check([session("a", appendSolve(shorter, rows(1, 260)[0]))]);
});

it("matches full replay through tracked changes at every session boundary", () => {
  const check = replay();
  const parts: PersistedSolve[][] = [rows(130, 75), rows(135), rows(150, 20)];
  const send = () => check(parts.map((part, i) => session(String(i), part)));
  send();
  for (const [i, solve] of rows(90, 220).entries()) {
    const which = i % 3;
    const target = parts[which];
    switch (Math.floor(i / 3) % 5) {
      case 0: parts[which] = appendSolve(target, solve); break;
      case 1: parts[which] = patchSolve(target, 0, { penalty: "DNF" }); break;
      case 2: parts[which] = removeSolve(target, target.length - 1); break;
      case 3: parts[which] = appendSolve(target, { ...solve, millis: 1, localCreatedAt: 0 }); break;
      default: parts[which] = removeSolve(target, solve.millis % target.length);
    }
    expect(send().type).toBe("patch");
    if (i % 13 === 0) {
      parts.reverse();
      send();
    }
  }
});

it("keeps offsets independent for two events edited in different sessions", () => {
  const check = replay();
  const first = rows(260), second = rows(120, 200);
  const left = rows(100, 0, other), right = rows(260, 100, other);
  const sessions = (a: PersistedSolve[], b: PersistedSolve[]) => [
    { id: "same", solves: { [event]: first, [other]: b } },
    { id: "same", solves: { [event]: a, [other]: right } },
  ];
  check(sessions(second, left));
  const updated = sessions(patchSolve(second, 3, { millis: 2 }), appendSolve(left, rows(1, 600, other)[0]));
  const message = check(updated);
  if (message.type !== "patch") throw Error("expected patch");
  expect(message.changes).toMatchObject([
    { event: other, start: 100, remove: 0 },
    { event, start: 263, remove: 1 },
  ]);
  check(updated, other);
});
