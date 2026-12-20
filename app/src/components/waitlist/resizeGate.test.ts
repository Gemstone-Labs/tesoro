import { expect, it, vi } from "vitest";
import { createResizeGate } from "./resizeGate";

function setup() {
  const timers = new Map<number, () => void>();
  let id = 0;
  const apply = vi.fn();
  const schedule = vi.fn((callback: () => void, delay: number) => {
    expect(delay).toBe(150);
    timers.set(id, callback);
    return id++;
  });
  const gate = createResizeGate([1440, 900], apply, schedule, (handle) => timers.delete(handle));
  function flush() {
    const callbacks = [...timers.values()];
    timers.clear();
    callbacks.forEach((callback) => callback());
  }
  return { ...gate, timers, schedule, flush, apply };
}

it("immediately applies the rounded first size so fractional widths cannot straddle a breakpoint", () => {
  const { observe, timers, apply } = setup();
  observe(640.25, 844.4);
  expect(apply.mock.calls).toEqual([[640, 844]]);
  expect(timers.size).toBe(0);
});

it("skips rounded matches and debounces even when the first observation matched", () => {
  const { observe, timers, flush, apply } = setup();
  observe(1440.2, 899.8);
  expect(timers.size).toBe(0);
  observe(390, 844);
  expect(apply).not.toHaveBeenCalled();
  flush();
  observe(389.8, 844.4);
  expect(timers.size).toBe(0);
  expect(apply.mock.calls).toEqual([[390, 844]]);
});

it("restarts the 150 ms delay and applies only the latest rounded size", () => {
  const { observe, timers, schedule, flush, apply } = setup();
  observe(390, 844);
  observe(390, 810);
  observe(390.2, 779.8);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(timers.size).toBe(1);
  expect(apply.mock.calls).toEqual([[390, 844]]);
  flush();
  observe(390, 844);
  expect(apply).toHaveBeenCalledTimes(2);
  flush();
  expect(apply.mock.calls).toEqual([[390, 844], [390, 780], [390, 844]]);
});

it("drops a pending resize when the size returns to the applied value", () => {
  const { observe, flush, apply } = setup();
  observe(390, 844);
  observe(390, 780);
  observe(390, 844);
  flush();
  expect(apply.mock.calls).toEqual([[390, 844]]);
});

it("cancels the pending timer on disposal", () => {
  const { observe, dispose, timers, flush, apply } = setup();
  observe(390, 844);
  observe(390, 780);
  dispose();
  expect(timers.size).toBe(0);
  flush();
  expect(apply.mock.calls).toEqual([[390, 844]]);
});
