import { mock } from "node:test";

/**
 * Runs `work` with `Date` and `setTimeout` mocked and returns its value with the milliseconds that passed on that clock.
 * Time moves one millisecond at a time and only once every settled promise has run, so a test of a time limit checks the
 * limit and not how busy the machine is. `work` must wait on timers only: real input or output takes no time here.
 */
export async function onFakeTime<T>(work: () => Promise<T>, limitMs = 60_000): Promise<{ value: T; took: number }> {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  try {
    const started = Date.now();
    let running = true;
    const result = work().finally(() => (running = false));
    result.catch(() => undefined); // awaited below, after the clock has stopped
    for (;;) {
      await new Promise((r) => setImmediate(r));
      if (!running) break;
      if (Date.now() - started >= limitMs) throw new Error(`the work was still waiting after ${limitMs} ms of fake time`);
      mock.timers.tick(1);
    }
    return { took: Date.now() - started, value: await result };
  } finally {
    mock.timers.reset();
  }
}
