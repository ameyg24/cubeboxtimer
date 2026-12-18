import { describe, it, expect } from "vitest";
import {
  PROTOCOL_VERSION,
  WORKER_NODES,
  validateClientMessage,
  serializeError,
} from "../protocol";

const initialize = {
  protocolVersion: PROTOCOL_VERSION,
  type: "initialize",
  datasetVersion: 1,
  solvesByEvent: { "3x3x3": [{ id: "a", millis: 10000, cubeDimension: "3x3x3", localCreatedAt: 1 }] },
  competitions: [],
};

const compute = {
  protocolVersion: PROTOCOL_VERSION,
  type: "compute",
  requestId: 1,
  datasetVersion: 1,
  event: "3x3x3",
  now: 1000,
  nodes: ["recordHistory", "practiceCoach"],
};

describe("validateClientMessage", () => {
  it("accepts a valid initialize message", () => {
    expect(validateClientMessage(initialize)).toEqual({ ok: true, message: initialize });
  });

  it("accepts a valid compute message", () => {
    expect(validateClientMessage(compute)).toEqual({ ok: true, message: compute });
  });

  it("rejects malformed messages deterministically", () => {
    const malformed = [
      null,
      42,
      "compute",
      {},
      { protocolVersion: PROTOCOL_VERSION, type: "unknown" },
      { protocolVersion: PROTOCOL_VERSION, type: "initialize", datasetVersion: 1 }, // missing payload
      { protocolVersion: PROTOCOL_VERSION, type: "compute", requestId: 1, datasetVersion: 1, event: "3x3x3", now: 1 }, // missing nodes
      { ...compute, nodes: [] },
      { ...compute, nodes: ["notANode"] },
      { ...compute, now: "today" },
      { ...compute, event: "" },
    ];
    for (const message of malformed) {
      const result = validateClientMessage(message);
      expect(result.ok, JSON.stringify(message)).toBe(false);
      if (!result.ok) expect(typeof result.reason).toBe("string");
      expect(validateClientMessage(message)).toEqual(result);
    }
  });

  it("rejects a protocol-version mismatch", () => {
    const result = validateClientMessage({ ...compute, protocolVersion: 2 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/protocolVersion/);
  });

  it("every request type survives a structured-clone round trip", () => {
    expect(structuredClone(initialize)).toEqual(initialize);
    expect(structuredClone(compute)).toEqual(compute);
  });

  it("knows every node name exactly once", () => {
    expect(new Set(WORKER_NODES).size).toBe(WORKER_NODES.length);
  });
});

describe("serializeError", () => {
  it("keeps only name and message, both cloneable", () => {
    class WeirdError extends Error {
      // Functions are not structured-cloneable; they must not cross.
      callback = () => 42;
    }
    const serialized = serializeError(new WeirdError("boom"));
    expect(serialized).toEqual({ name: "Error", message: "boom" });
    expect(structuredClone(serialized)).toEqual(serialized);
  });

  it("stringifies non-Error throwables", () => {
    expect(serializeError("plain string")).toEqual({ name: "Error", message: "plain string" });
  });
});

const patch = {
  type: "patch", protocolVersion: PROTOCOL_VERSION, baseVersion: 1, datasetVersion: 2,
  changes: [{ event: "3x3x3", start: 0, remove: 1, insert: [] }],
};

it("accepts a cloned patch only with consecutive positive safe versions", () => {
  expect(validateClientMessage(structuredClone(patch))).toEqual({ ok: true, message: patch });
  for (const [baseVersion, datasetVersion] of [[0, 1], [1, 1], [1, 3], [1.5, 2.5],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]]) {
    expect(validateClientMessage({ ...patch, baseVersion, datasetVersion }).ok).toBe(false);
  }
});

it("rejects ambiguous patches before applying any changes", () => {
  const change = patch.changes[0];
  for (const changes of [null, [change, change], [null], [{ ...change, event: "" }],
    [{ ...change, start: -1 }], [{ ...change, remove: 1.5 }], [{ ...change, start: Infinity }],
    [{ ...change, insert: {} }], [{ ...change, insert: [null] }]]) {
    expect(validateClientMessage({ ...patch, changes }).ok).toBe(false);
  }
  expect(validateClientMessage({ ...patch, competitions: {} }).ok).toBe(false);
});
