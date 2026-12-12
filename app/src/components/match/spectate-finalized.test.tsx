import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainMatch } from "@/lib/chain/read";
import { VanguardSpectate } from "@/games/vanguard/VanguardSpectate";
import { DuelSpectate } from "./DuelSpectate";

// A small stand-in for React that keeps state and refs between renders, so a page can be rendered while the Match runs
// and again once it is settled.
const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  effects: [] as (() => void | (() => void))[],
  cleanups: [] as (() => void)[],
  game: vi.fn(),
}));
vi.mock("react", async (original) => {
  const slot = <T,>(make: () => T): T => {
    const i = h.at++;
    if (!(i in h.slots)) h.slots[i] = make();
    return h.slots[i] as T;
  };
  return {
    ...(await original<typeof import("react")>()),
    useState: (value: unknown) =>
      slot(() => {
        const s: [unknown, (v: unknown) => void] = [value, (v) => (s[0] = typeof v === "function" ? (v as (x: unknown) => unknown)(s[0]) : v)];
        return s;
      }),
    useRef: (current: unknown) => slot(() => ({ current })),
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useEffect: (effect: () => void | (() => void)) => h.effects.push(effect),
  };
});
vi.mock("@/lib/end-state", () => ({ useEndState: () => ({ status: "loading" }) }));
vi.mock("@/lib/chain/client", () => ({ getTradingDuel: h.game, getVanguard: h.game }));
vi.mock("@solana/web3.js", async (original) => ({
  ...(await original<typeof import("@solana/web3.js")>()),
  Connection: class {
    getAccountInfo = async () => null;
  },
}));
vi.mock("@/games/vanguard/spectate", async (original) => ({
  ...(await original<typeof import("@/games/vanguard/spectate")>()),
  publicConnection: () => ({}),
  readPublicBattle: async () => null,
}));

const address = new PublicKey(new Uint8Array(32).fill(1));
const match = (status: "active" | "settled") => ({ id: "1", address, status, asset: 0, sides: [null, null] }) as unknown as ChainMatch;
const assignment = { address: new PublicKey(new Uint8Array(32).fill(2)), tesoroMatch: address, generation: 0, index: 0, epoch: 1 };

async function render(page: () => unknown) {
  for (const cleanup of h.cleanups.splice(0)) cleanup();
  h.at = 0;
  h.effects.length = 0;
  page();
  for (const effect of h.effects) {
    const cleanup = effect();
    if (cleanup) h.cleanups.push(cleanup);
  }
  await vi.advanceTimersByTimeAsync(10);
}

afterEach(() => {
  for (const cleanup of h.cleanups.splice(0)) cleanup();
  h.slots.length = 0;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a spectator who watched the Match, once finalize closed its Assignment (ticket 11)", () => {
  it("Trading Duel reads the final board through the Assignment seen while it ran", async () => {
    vi.useFakeTimers();
    const readDuelOnBase = vi.fn().mockResolvedValue(null);
    h.game.mockReturnValue({ readAssignment: vi.fn().mockResolvedValueOnce(assignment).mockResolvedValue(null), readDuelOnBase });
    await render(() => DuelSpectate({ m: match("active") }));
    await render(() => DuelSpectate({ m: match("settled") }));
    expect(readDuelOnBase).toHaveBeenCalledWith(assignment);
  });

  it("Vanguard reads the final board through the Assignment seen while it ran", async () => {
    vi.useFakeTimers();
    const readBattleOnBase = vi.fn().mockResolvedValue(null);
    h.game.mockReturnValue({ readAssignment: vi.fn().mockResolvedValueOnce(assignment).mockResolvedValue(null), readBattleOnBase });
    await render(() => VanguardSpectate({ m: match("active") }));
    await render(() => VanguardSpectate({ m: match("settled") }));
    expect(readBattleOnBase).toHaveBeenCalledWith(assignment);
  });
});
