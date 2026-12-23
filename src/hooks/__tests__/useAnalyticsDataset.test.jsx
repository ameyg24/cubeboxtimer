// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useAnalyticsDataset } from "../useAnalyticsDataset";
import { createSessionProjection } from "../../worker/sessionProjection";
import { datasetMessage } from "../../worker/datasetPatch";

it("keeps row identities across flattened sessions and sends only the active session insertion", () => {
  const client = { setDataset: vi.fn() };
  const event = "3x3x3";
  const a = { id: "a", millis: 12000 }, b = { id: "b", millis: 13000 };
  const c = { id: "c", millis: 14000 };
  const session = rows => ({ solves: { [event]: rows } });
  const project = createSessionProjection();
  const initialProps = { solvesByEvent: project([session([a]), session([b])]), competitions: [], ready: false, client };
  const { rerender } = renderHook(props => useAnalyticsDataset(props), { initialProps });
  expect(client.setDataset).not.toHaveBeenCalled();
  rerender({ ...initialProps, ready: true });
  rerender({ ...initialProps, ready: true, solvesByEvent: project([session([a, c]), session([b])]) });
  const [[first, options], [next, nextOptions]] = client.setDataset.mock.calls;
  expect(options.immutable && nextOptions.immutable).toBe(true);
  expect(datasetMessage(first, next, 2)).toMatchObject({
    type: "patch", changes: [{ event, start: 1, remove: 0, insert: [c] }],
  });
});

it("skips session renames but delivers competition changes using the same solve groups", () => {
  const client = { setDataset: vi.fn() };
  const project = createSessionProjection();
  const s = { solves: { "3x3x3": [{ id: "a", millis: 1 }] } };
  const initialProps = { client, solvesByEvent: project([s]), competitions: [], ready: true };
  const { rerender } = renderHook(props => useAnalyticsDataset(props), { initialProps });
  rerender({ ...initialProps, solvesByEvent: project([{ ...s, name: "renamed" }]) });
  expect(client.setDataset).toHaveBeenCalledTimes(1);
  const competitions = [{ id: "c" }];
  rerender({ ...initialProps, competitions });
  expect(client.setDataset).toHaveBeenCalledTimes(2);
  const [[before], [after]] = client.setDataset.mock.calls;
  expect(datasetMessage(before, after, 2)).toMatchObject({ type: "patch", changes: [], competitions });
});

it("drops intermediate snapshots during rehydration and sends the final cleared state", () => {
  const client = { setDataset: vi.fn() };
  const project = createSessionProjection();
  const full = project([{ solves: { "3x3x3": [{ id: "a", millis: 1 }] } }]);
  const initialProps = { client, solvesByEvent: full, competitions: [], ready: true };
  const { rerender } = renderHook(props => useAnalyticsDataset(props), { initialProps });
  rerender({ ...initialProps, ready: false });
  const empty = project([]);
  rerender({ ...initialProps, ready: false, solvesByEvent: empty });
  expect(client.setDataset).toHaveBeenCalledTimes(1);
  rerender({ ...initialProps, solvesByEvent: empty });
  const [[before], [after]] = client.setDataset.mock.calls;
  expect(datasetMessage(before, after, 2)).toMatchObject({
    changes: [{ event: "3x3x3", start: 0, remove: 1, insert: [] }],
  });
});
