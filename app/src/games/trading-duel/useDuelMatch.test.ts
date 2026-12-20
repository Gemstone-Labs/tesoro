import { readFileSync } from "node:fs";
import { AnchorProvider, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import idl from "@/lib/chain/idl/trading_duel.json";
import { matchAddressOf } from "@/lib/chain/match-id";
import { decodeAssignment } from "./chain";
import { useDuelMatch } from "./useDuelMatch";

const mocks = vi.hoisted(() => ({ effects: [] as (() => void | (() => void))[], fetchMatch: vi.fn(), game: vi.fn(), finishMatchFree: vi.fn() }));
// Drive the real hook's polling without a browser or a network connection.
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => mocks.effects.push(effect),
}));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => ({ getAccessToken: async () => null }) }));
vi.mock("@/lib/chain/client", () => ({ getTradingDuel: mocks.game }));
vi.mock("@/lib/chain/read", () => ({ fetchMatch: mocks.fetchMatch }));
vi.mock("@/lib/chain/finish-match-client", () => ({ finishMatchFree: mocks.finishMatchFree, finalizeAndFinishFree: vi.fn() }));

const fixture = JSON.parse(readFileSync(new URL("../../../../keeper/fixtures/trading-duel-layouts.json", import.meta.url), "utf8"));
const coder = new Program(idl as unknown as Idl, new AnchorProvider(new Connection("http://127.0.0.1:1"), {} as never, {})).coder.accounts;
const key = new PublicKey(new Uint8Array(32).fill(1));
const id = `${key.toBase58()}-0`;
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  mocks.effects.length = 0;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Trading Duel, the settled page after finalize closed the Assignment (ticket 11)", () => {
  it("reads the final board through the Assignment it saw while the Match ran", async () => {
    vi.useFakeTimers();
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), tesoroMatch: matchAddressOf(id) };
    // Finalize closed the Assignment: it reads as missing from the moment the Match is settled.
    const readAssignment = vi.fn().mockResolvedValueOnce(assignment).mockResolvedValue(null);
    const readDuelOnBase = vi.fn().mockResolvedValue(null);
    mocks.game.mockReturnValue({ readAssignment, readTable: vi.fn().mockResolvedValue(null), readDuelOnBase });
    mocks.fetchMatch
      .mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 })
      .mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600, winner: "joiner" });
    useDuelMatch(id, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    await vi.advanceTimersByTimeAsync(4_000);
    expect(readDuelOnBase).toHaveBeenCalledWith(assignment);
  });
});

describe("Trading Duel, a settled Match left open (runtime-perf 05)", () => {
  function useSettledMatch() {
    vi.useFakeTimers();
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), tesoroMatch: matchAddressOf(id) };
    const readDuelOnBase = vi.fn().mockResolvedValue(null);
    mocks.game.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(null), readDuelOnBase });
    mocks.fetchMatch.mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600, winner: "joiner" });
    const onSettled = vi.fn();
    useDuelMatch(id, { publicKey: key } as never, onSettled);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    return { readDuelOnBase, onSettled };
  }

  it("shows the result once, then reads nothing more once the Match is finished", async () => {
    mocks.finishMatchFree.mockResolvedValue({ done: true, signatures: [] });
    const { readDuelOnBase, onSettled } = useSettledMatch();
    await vi.advanceTimersByTimeAsync(3_000);
    const reads = mocks.fetchMatch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.fetchMatch).toHaveBeenCalledTimes(reads);
    expect(readDuelOnBase).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(mocks.finishMatchFree).toHaveBeenCalledTimes(1);
  });

  it("keeps driving while the Match still has to be closed, so the finisher is retried", async () => {
    mocks.finishMatchFree.mockResolvedValue({ done: false, stalled: "step-limit", signatures: [] });
    useSettledMatch();
    await vi.advanceTimersByTimeAsync(3_000);
    const reads = mocks.fetchMatch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.fetchMatch.mock.calls.length).toBeGreaterThan(reads + 5);
    expect(mocks.finishMatchFree.mock.calls.length).toBeGreaterThan(5);
  });
});
