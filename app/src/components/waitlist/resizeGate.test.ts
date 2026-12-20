import { expect, it, vi } from "vitest";
import { createResizeGate } from "./resizeGate";

function setup() {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  const apply = vi.fn();
  const gate = createResizeGate([1440, 900], apply, (callback) => {
    frames.set(id, callback);
    return id++;
  }, (handle) => frames.delete(handle));
  function flush() {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  }
  return { ...gate, frames, flush, apply };
}

it("skips rounded matches against both the initial and last applied size", () => {
  const { observe, frames, flush, apply } = setup();
  observe(1440.2, 899.8);
  expect(frames.size).toBe(0);
  observe(390, 844);
  flush();
  expect(apply).toHaveBeenCalledWith(390, 844);
  observe(389.8, 844.4);
  flush();
  expect(apply).toHaveBeenCalledTimes(1);
});

it("applies only the latest size in each frame", () => {
  const { observe, frames, flush, apply } = setup();
  observe(390, 844);
  observe(390, 810);
  observe(390, 780);
  expect(apply).not.toHaveBeenCalled();
  expect(frames.size).toBe(1);
  flush();
  observe(390, 844);
  flush();
  expect(apply.mock.calls).toEqual([[390, 780], [390, 844]]);
});

it("drops an intermediate resize when the size returns to the applied value", () => {
  const { observe, flush, apply } = setup();
  observe(1400, 900);
  observe(1440, 900);
  flush();
  expect(apply).not.toHaveBeenCalled();
});

it("cancels the pending frame on disposal", () => {
  const { observe, dispose, frames, flush, apply } = setup();
  observe(390, 844);
  dispose();
  expect(frames.size).toBe(0);
  flush();
  expect(apply).not.toHaveBeenCalled();
});

it("applies the rounded size so a fractional width cannot straddle a breakpoint", () => {
  const { observe, flush, apply } = setup();
  observe(640.25, 844.4);
  flush();
  expect(apply).toHaveBeenCalledWith(640, 844);
});
