// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useHoldemMatch } from "./holdem/useHoldemMatch";
import { useDuelMatch } from "./trading-duel/useDuelMatch";

const mocks = vi.hoisted(() => ({ fetchMatch: vi.fn(), finishMatchFree: vi.fn() }));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => ({ getAccessToken: async () => null }) }));
vi.mock("@/lib/chain/read", () => ({ fetchMatch: mocks.fetchMatch }));
vi.mock("@/lib/chain/finish-match-client", () => ({ finishMatchFree: mocks.finishMatchFree, finalizeAndFinishFree: vi.fn() }));
vi.mock("@/lib/chain/client", () => {
  const game = { readAssignment: async () => null, readTableOnBase: async () => null, readDuelOnBase: async () => null };
  return { getHoldem: () => game, getTradingDuel: () => game };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const key = new PublicKey(new Uint8Array(32).fill(1));
const id = `${key.toBase58()}-0`;
const signer = { publicKey: key } as never;

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe.each([
  ["Hold'em", useHoldemMatch],
  ["Trading Duel", useDuelMatch],
])("%s, a settled Match page left open in a real React tree (runtime-perf 05)", (_, useMatch) => {
  it("stops reading once finished, even when the page re-renders with a new onSettled", async () => {
    vi.useFakeTimers();
    mocks.fetchMatch.mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600, winner: "joiner" });
    mocks.finishMatchFree.mockResolvedValue({ done: true, signatures: [] });
    function Page() {
      useMatch(id, signer, () => undefined);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Page />));
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    const reads = mocks.fetchMatch.mock.calls.length;
    for (let i = 0; i < 3; i++) await act(async () => root.render(<Page />));
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(mocks.fetchMatch).toHaveBeenCalledTimes(reads);
    expect(reads).toBeLessThanOrEqual(3);
    await act(async () => root.unmount());
  });
});
