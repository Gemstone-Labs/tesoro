// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchRun } from "@/games/block-puzzle/BlockPuzzleGame";
import type { BurstView } from "@/games/block-puzzle/useBurstMatch";
import { afterRunLine } from "@/games/block-puzzle/burst-copy";
import { FREEZE_OFFSET_SLOTS, PLAY_SECS, TABLE_PHASE } from "@/games/block-puzzle/live-chain";
import { sampleClock } from "@/games/block-puzzle/live-clock";
import { ASSIGNED, SECS, blankTable, fixtureKey } from "@/games/block-puzzle/live-fixtures";
import type { StripState } from "@/games/block-puzzle/opponent";
import type { ChainMatch } from "@/lib/chain/read";

const h = vi.hoisted(() => ({ view: null as unknown as BurstView, gameRenders: 0, strips: [] as string[] }));
vi.mock("@/lib/account", () => ({
  useAccount: () => ({
    auth: { status: "signed-in", signer: { publicKey: {} }, getAccessToken: async () => null, openSignIn: () => {} },
    refresh: async () => true,
    snapshot: { accountKey: { toBase58: () => "Ana" } },
  }),
}));
vi.mock("@/lib/seat/useMatchSigner", () => ({ useMatchSigner: () => ({ signer: { publicKey: {} } }) }));
vi.mock("@/lib/chain/usePresence", () => ({ useOpenerPresence: () => {} }));
vi.mock("@/games/block-puzzle/useBurstMatch", () => ({ useBurstMatch: () => ({ view: h.view, tick: async () => {} }) }));
// The board: counts its renders and shows what the Match page hands it.
vi.mock("@/games/block-puzzle/BlockPuzzleGame", () => ({
  BlockPuzzleGame: ({ matchPanel, overNote }: { matchPanel?: ReactNode; overNote?: ReactNode }) => {
    h.gameRenders++;
    return (
      <div>
        <p className="over">{overNote}</p>
        {matchPanel}
      </div>
    );
  },
}));
vi.mock("./BurstOpponentStrip", () => ({
  BurstOpponentStrip: ({ state }: { state: StripState }) => {
    h.strips.push(state.kind);
    return <p className="strip">{state.kind}</p>;
  },
}));

const { MatchView } = await import("./MatchView");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const MATCH_ID = `${fixtureKey(1).toBase58()}-7`;
const START = ASSIGNED + 70 * SECS;
const match = { id: 7n, opponent: "Ben", entry: 1000, challenge: false, seat: 0, status: "active", deadline: 0 } as unknown as ChainMatch;
const table = blankTable({ phase: TABLE_PHASE.getReady, seatsOpen: true, checkedIn: [true, true], seedReady: true, startSlot: START, shownScore: [120, 104], shownMoves: [11, 1] });
const run: MatchRun = { seed: 1n, remainingMs: () => 0, entry: 1000, win: { kind: "free" }, onMove: () => {}, onEnd: () => {} };

let root: Root;
let host: HTMLElement;

/** The page at `slot` on the table's clock, now. */
function viewAt(stage: BurstView["stage"], slot: number, over: Partial<BurstView> = {}): BurstView {
  return {
    stage, match, seat: 0, assignment: {} as BurstView["assignment"], table, clock: sampleClock(slot, performance.now()), run: null,
    elsewhere: false, ownOver: false, reason: null, result: null, note: "", error: null, sigs: [], refundable: false, commit: null, reconnecting: false,
    ...over,
  };
}
const mount = () => act(() => root.render(<MatchView matchId={MATCH_ID} />));
/** 250 ms steps, each its own act, so every timer-driven update commits on its own as in a browser. */
const step = async (ms: number) => {
  for (let t = 0; t < ms; t += 250) await act(async () => void (await vi.advanceTimersByTimeAsync(250)));
};
const text = (sel: string) => host.querySelector(sel)?.textContent ?? "";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  h.gameRenders = 0;
  h.strips = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a live Block Burst Match page", () => {
  it("leaves the board alone while the opponent strip follows the clock 4 times a second", async () => {
    // 79.5 s into the run: their score shows, and hides at 80 s
    h.view = viewAt("playing", START + FREEZE_OFFSET_SLOTS - SECS / 2, { run });
    await mount();
    const boardRenders = h.gameRenders;
    const stripRenders = h.strips.length;
    expect(text(".strip")).toBe("live");
    await step(2000);
    expect(h.gameRenders).toBe(boardRenders);
    expect(h.strips.length - stripRenders).toBeGreaterThanOrEqual(7);
    expect(text(".strip")).toBe("hidden");
  });

  it("re-renders the strip, not the board, when a new table read arrives", async () => {
    h.view = viewAt("playing", START + 20 * SECS, { run });
    await mount();
    const boardRenders = h.gameRenders;
    expect(text(".strip")).toBe("live");
    h.view = { ...h.view, table: { ...table, shownScore: [120, 300] }, reconnecting: true };
    await mount();
    expect(h.gameRenders).toBe(boardRenders);
    expect(text(".strip")).toBe("live");
    expect(host.textContent).toContain("Reconnecting…");
  });

  it("says the same line under your final score as the clock runs out on your opponent", async () => {
    // Your run is over and theirs has 0.5 s left: then the grace begins and both scores are added up.
    const slot = START + PLAY_SECS * SECS - SECS / 2;
    h.view = viewAt("playing", slot, { run, ownOver: true });
    await mount();
    expect(text(".over")).toBe(afterRunLine({ phase: "frozen", tableClosed: false, commit: null }));
    await step(1000);
    expect(text(".over")).toBe(afterRunLine({ phase: "grace", tableClosed: false, commit: null }));
  });

  it("counts down the get-ready seconds", async () => {
    h.view = viewAt("getReady", START - 3 * SECS);
    await mount();
    expect(host.textContent).toContain("Starting in 3");
    await step(1000);
    expect(host.textContent).toContain("Starting in 2");
  });
});
