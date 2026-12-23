import { expect, it } from "vitest";
import { history } from "../../../scripts/rollingData";
import { computeRecordHistory, toChronological, type TimedSolve } from "../../analytics/records";
import type { PersistedSession, PersistedSolve } from "../../storage/types";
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
