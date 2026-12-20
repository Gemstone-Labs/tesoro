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
  connections: 0,
  tableReads: 0,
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
    constructor() {
      h.connections++;
    }
    getAccountInfo = async () => (h.tableReads++, null);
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
  h.connections = 0;
  h.tableReads = 0;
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

describe("a spectator watching a live Trading Duel (runtime-perf 05)", () => {
  it("reads the public table every 3 s through one rollup connection, and the Assignment once", async () => {
    vi.useFakeTimers();
    const readAssignment = vi.fn().mockResolvedValue(assignment);
    h.game.mockReturnValue({ readAssignment });
    await render(() => DuelSpectate({ m: match("active") }));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(h.tableReads).toBe(4);
    expect(h.connections).toBe(1);
    expect(readAssignment).toHaveBeenCalledTimes(1);
  });
});
