// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ merge: "idle", mounts: 0, hint: null as string | null, reads: 0, onChain: (() => null) as () => string | null, inHistory: (() => null) as () => string | null }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ snapshot: null, auth: {} }) }));
vi.mock("@/lib/chain/client", () => ({
  getChain: () => ({
    core: { account: { matchState: { fetchNullable: async () => { s.reads++; const game = s.onChain(); return game && { inner: { game: new Uint8Array(32), named: game } }; } } } },
  }),
}));
let named: string | null = null;
vi.mock("@/lib/chain/read", () => ({
  gameOf: () => named,
  readClosedMatch: async () => {
    const game = s.inHistory();
    return game && { game };
  },
}));
vi.mock("@/lib/chain/entered-hint", () => ({ enteredHint: () => (s.hint ? { game: s.hint } : null) }));
vi.mock("@/lib/chain/useQueueMerge", () => ({ useQueueMerge: () => ({ phase: s.merge, error: null }) }));
vi.mock("@/games/fx", () => ({ Arena: ({ children }: { children: React.ReactNode }) => children }));
const page = (name: string) =>
  function Page({ matchId }: { matchId: string }) {
    useEffect(() => void s.mounts++, []);
    return <i>{name} {matchId.slice(-1)}</i>;
  };
vi.mock("@/games/holdem/HoldemMatchView", () => ({ HoldemMatchView: page("holdem") }));
vi.mock("@/games/trading-duel/TradingDuelMatchView", () => ({ TradingDuelMatchView: page("trading-duel") }));
vi.mock("@/games/vanguard/VanguardMatchView", () => ({ VanguardMatchView: page("vanguard") }));
vi.mock("./MatchView", () => ({ MatchView: page("block-puzzle") }));
vi.mock("./MatchStage", () => ({ MatchStageLoading: ({ step }: { step?: string }) => <i>{step ?? "loading"}</i> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "So11111111111111111111111111111111111111112";
const UNREACHED = "We can’t reach this Match yet. Trying again";
const UNFOUND = "We can’t find this Match yet. Trying again";
const down = () => {
  throw new Error("no answer");
};
const held = (game: string) => () => (named = game);
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
let end = async () => {};

async function open(id: string) {
  const { MatchRoute } = await import("./MatchRoute");
  const host = document.createElement("div");
  const root = createRoot(host);
  end = () => act(async () => root.unmount());
  const show = async (matchId: string) => {
    await act(async () => root.render(<MatchRoute matchId={matchId} />));
    await pass(10);
  };
  await show(id);
  return { text: () => host.textContent, show };
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(s, { merge: "idle", mounts: 0, hint: null, reads: 0, onChain: () => null, inHistory: () => null });
});
afterEach(async () => {
  await end();
  vi.useRealTimers();
});

it.each(["holdem", "trading-duel", "vanguard"])("a failed read, then a good one, opens the %s page", async (game) => {
  s.onChain = down;
  const p = await open(`${KEY}-1`);
  expect(p.text()).toBe(UNREACHED);
  s.onChain = held(game);
  await pass(1_000);
  expect(p.text()).toBe(`${game} 1`);
  expect(s.mounts).toBe(1);
});

it.each(["holdem", "trading-duel", "vanguard"])("a finished %s Match whose history read failed once opens its own page", async (game) => {
  s.inHistory = down;
  const p = await open(`${KEY}-1`);
  expect(p.text()).toBe(UNREACHED);
  s.inHistory = () => game;
  await pass(1_000);
  expect(p.text()).toBe(`${game} 1`);
});

it("a Block Burst link opens at once", async () => {
  s.onChain = held("block-puzzle");
  expect((await open(`${KEY}-1`)).text()).toBe("block-puzzle 1");
});

it("shows no Game's page while the reads keep failing, and keeps trying", async () => {
  let reads = 0;
  s.onChain = () => (reads++, down());
  const p = await open(`${KEY}-1`);
  await pass(60_000);
  expect(p.text()).toBe(UNREACHED);
  expect(s.mounts).toBe(0);
  expect(reads).toBeGreaterThan(10);
});

it.each(["holdem", "trading-duel", "vanguard"])("a just-opened %s Match, read from a node that is behind, opens its own page", async (game) => {
  const p = await open(`${KEY}-1`);
  expect(p.text()).toBe(UNFOUND);
  expect(s.mounts).toBe(0);
  s.onChain = held(game);
  await pass(1_000);
  expect(p.text()).toBe(`${game} 1`);
});

it("a just-closed Match whose history is not saved yet opens its own page once it is", async () => {
  const p = await open(`${KEY}-1`);
  await pass(20_000);
  expect(p.text()).toBe(UNFOUND);
  s.inHistory = () => "vanguard";
  await pass(5_000);
  expect(p.text()).toBe("vanguard 1");
  expect(s.mounts).toBe(1);
});

it("a link to no Match at all opens no Game's page, and is asked for less often after half a minute", async () => {
  const p = await open(`${KEY}-1`);
  await pass(45_000);
  expect(s.reads).toBeGreaterThan(6);
  s.reads = 0;
  await pass(300_000);
  expect(s.reads).toBeGreaterThan(5);
  expect(s.reads).toBeLessThanOrEqual(21);
  expect(p.text()).toBe(UNFOUND);
  expect(s.mounts).toBe(0);
});

it("keeps the Game this tab knows when the Match is not there yet", async () => {
  s.hint = "holdem";
  const p = await open(`${KEY}-1`);
  await pass(20_000);
  expect(p.text()).toBe("holdem 1");
  expect(s.mounts).toBe(1);
});

it("a key that names no Match is answered at once: Block Burst's page only says it is not found", async () => {
  s.inHistory = down;
  expect((await open("nonsense")).text()).toBe("block-puzzle e");
});

it("never shows the page of the Match before while the next one cannot be read", async () => {
  s.onChain = held("vanguard");
  const p = await open(`${KEY}-1`);
  s.onChain = down;
  await p.show(`${KEY}-2`);
  expect(p.text()).toBe(UNREACHED);
});

it("says above the Game's page that Solana is not answering, and leaves the page itself as it is", async () => {
  s.onChain = held("holdem");
  const p = await open(`${KEY}-1`);
  s.merge = "unread";
  await p.show(`${KEY}-1`);
  expect(p.text()).toBe("Solana isn’t answering right now. We keep trying.holdem 1");
  s.merge = "idle";
  await p.show(`${KEY}-1`);
  expect(p.text()).toBe("holdem 1");
  expect(s.mounts).toBe(1);
});
