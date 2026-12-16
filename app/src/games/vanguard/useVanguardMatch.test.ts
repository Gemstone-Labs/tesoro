import { readFileSync } from "node:fs";
import { AnchorProvider, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import idl from "@/lib/chain/idl/vanguard.json";
import { matchAddressOf } from "@/lib/chain/match-id";
import { decodeAssignment } from "./chain";
import { useVanguardMatch } from "./useVanguardMatch";

const mocks = vi.hoisted(() => ({ effects: [] as (() => void | (() => void))[], fetchMatch: vi.fn(), game: vi.fn() }));
// Drive the real hook's polling without a browser or a network connection.
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => mocks.effects.push(effect),
}));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => ({ getAccessToken: async () => null }) }));
vi.mock("@/lib/chain/client", () => ({ getVanguard: mocks.game }));
vi.mock("@/lib/chain/read", () => ({ fetchMatch: mocks.fetchMatch }));
vi.mock("@/lib/chain/finish-match-client", () => ({ finishMatchFree: vi.fn().mockResolvedValue(null), finalizeAndFinishFree: vi.fn() }));

const fixture = JSON.parse(readFileSync(new URL("../../../../keeper/fixtures/vanguard-layouts.json", import.meta.url), "utf8"));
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

describe("Vanguard, the settled page after finalize closed the Assignment (ticket 11)", () => {
  it("reads the final board through the Assignment it saw while the Match ran", async () => {
    vi.useFakeTimers();
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), tesoroMatch: matchAddressOf(id) };
    // Finalize closed the Assignment: it reads as missing from the moment the Match is settled.
    const readAssignment = vi.fn().mockResolvedValueOnce(assignment).mockResolvedValue(null);
    const readBattleOnBase = vi.fn().mockResolvedValue(null);
    mocks.game.mockReturnValue({ readAssignment, readTable: vi.fn().mockResolvedValue(null), readBattleOnBase });
    mocks.fetchMatch
      .mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 })
      .mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600, winner: "joiner" });
    useVanguardMatch(id, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    await vi.advanceTimersByTimeAsync(4_000);
    expect(readBattleOnBase).toHaveBeenCalledWith(assignment);
  });
});
