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
