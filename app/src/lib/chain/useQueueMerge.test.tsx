// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { QueueMerge } from "./merge-check";

/** Ana waits alone in a Queue Match; only the reads of it are told to fail. */
const s = vi.hoisted(() => {
  const account = { auth: { signer: {}, getAccessToken: async () => "" }, snapshot: { accountKey: { toBase58: () => "So11111111111111111111111111111111111111112" } } };
  return { down: false, reads: 0, looks: 0, account, router: { replace: () => {} } };
});
vi.mock("next/navigation", () => ({ useRouter: () => s.router }));
vi.mock("@/lib/account", () => ({ useAccount: () => s.account }));
vi.mock("./read", () => ({
  fetchMatch: async () => {
    s.reads++;
    if (s.down) throw new Error("503");
    return { status: "open", seat: 0, challenge: false, opponent: null, backing: null, backerSeat: null };
  },
}));
vi.mock("./match-flow", () => ({ mergeIntoOlderMatch: async () => (s.looks++, { moved: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
let phases: QueueMerge["phase"][] = [];
let end = async () => {};
beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(s, { down: false, reads: 0, looks: 0 });
  phases = [];
  const { useQueueMerge } = await import("./useQueueMerge");
  function Page() {
    const { phase } = useQueueMerge("So11111111111111111111111111111111111111112-1");
    useEffect(() => void phases.push(phase));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  end = () => act(async () => root.unmount());
  await act(async () => root.render(<Page />));
});
afterEach(async () => {
  await end();
  vi.useRealTimers();
});

it("one failed read changes nothing for a waiting Player, and the next one looks again", async () => {
  s.down = true;
  await pass(2_000);
  s.down = false;
  await pass(60_000);
  expect(new Set(phases)).toEqual(new Set(["idle"]));
  expect(s.looks).toBeGreaterThan(5);
});

it("reads that keep failing say so after a while, and keep trying until one is answered", async () => {
  s.down = true;
  await pass(20_000);
  expect(phases.at(-1)).toBe("idle");
  await pass(15_000);
  expect(phases.at(-1)).toBe("unread");
  const reads = s.reads;
  await pass(60_000);
  expect(s.reads).toBeGreaterThan(reads + 5);
  s.down = false;
  await pass(6_000);
  expect(phases.at(-1)).toBe("idle");
  expect(s.looks).toBeGreaterThan(0);
});
