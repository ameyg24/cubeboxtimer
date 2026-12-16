// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import Timer from "../Timer.jsx";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(initial = {}) {
  const complete = vi.fn();
  const running = vi.fn();
  let props = { onSolveComplete: complete, setTimerRunning: running, startSignal: 0, ...initial };
  const view = render(<Timer {...props} />);
  function update(changes) {
    props = { ...props, ...changes };
    view.rerender(<Timer {...props} />);
  }
  return { complete, running, update, unmount: view.unmount };
}

const space = () => fireEvent.keyDown(document, { code: "Space" });
const advance = (ms) => act(() => vi.advanceTimersByTime(ms));

it("includes the inspection penalty supplied with the start signal on Space stop", () => {
  const { update, complete } = setup();
  update({ startSignal: 1, pendingPenalty: "+2" });
  advance(1234);
  space();
  expect(complete).toHaveBeenCalledWith({ millis: 1234, penalty: "+2" });
});

it("sends a keyboard solve to the current completion handler", () => {
  const { update, complete } = setup();
  update({ startSignal: 1 });
  const current = vi.fn();
  update({ onSolveComplete: current });
  space();
  expect(current).toHaveBeenCalledOnce();
  expect(complete).not.toHaveBeenCalled();
});

it("ignores repeat start signals mid-solve without resetting elapsed time", () => {
  const { update, running, complete } = setup();
  update({ startSignal: 1 });
  advance(350);
  update({ startSignal: 2 });
  advance(475);
  space();
  expect(complete).toHaveBeenCalledWith({ millis: 825, penalty: null });
  expect(running.mock.calls).toEqual([[true], [false]]);
});

it("waits for a fresh signal after inspection blocks a start", () => {
  const { update, running } = setup({ inspectionActive: true });
  update({ startSignal: 1 });
  update({ inspectionActive: false });
  expect(running).not.toHaveBeenCalled();
  update({ startSignal: 2 });
  expect(running).toHaveBeenCalledWith(true);
});

it("cancels a zero-valued animation request on stop", () => {
  const request = vi.spyOn(window, "requestAnimationFrame").mockReturnValueOnce(0);
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  try {
    const { update } = setup();
    update({ startSignal: 1 });
    space();
    expect(cancel).toHaveBeenCalledWith(0);
  } finally {
    request.mockRestore();
    cancel.mockRestore();
  }
});

it("releases the animation and keyboard listener on unmount", () => {
  const { update, unmount, complete } = setup();
  const baseline = vi.getTimerCount();
  update({ startSignal: 1 });
  expect(vi.getTimerCount()).toBeGreaterThan(baseline);
  unmount();
  space();
  expect(vi.getTimerCount()).toBe(baseline);
  expect(complete).not.toHaveBeenCalled();
});

it("records only one solve for consecutive stop presses", () => {
  const { update, complete } = setup();
  update({ startSignal: 1 });
  space();
  space();
  expect(complete).toHaveBeenCalledOnce();
});

it("ignores auto-repeat while Space is held", () => {
  const { update, complete } = setup();
  update({ startSignal: 1 });
  fireEvent.keyDown(document, { code: "Space", repeat: true });
  expect(complete).not.toHaveBeenCalled();
  space();
  expect(complete).toHaveBeenCalledOnce();
});

it("freezes the displayed result between frames until the next start", () => {
  const { update } = setup();
  const value = screen.getByRole("timer", { name: "Elapsed time in seconds" });
  update({ startSignal: 1 });
  advance(1001);
  space();
  advance(500);
  expect(value).toHaveTextContent("1.00");
  update({ startSignal: 2 });
  expect(value).toHaveTextContent("0.00");
});

it("keeps click and keyboard results consistent across successive solves", () => {
  const { update, complete } = setup({ pendingPenalty: "+2" });
  fireEvent.click(screen.getByRole("button", { name: "Start timer" }));
  advance(723);
  fireEvent.click(screen.getByRole("button", { name: "Stop timer" }));
  update({ startSignal: 1, pendingPenalty: null });
  advance(314);
  space();
  expect(complete.mock.calls).toEqual([
    [{ millis: 723, penalty: "+2" }],
    [{ millis: 314, penalty: null }],
  ]);
});
