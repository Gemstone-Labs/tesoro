import type { Decorator } from "@storybook/nextjs-vite";
import { PublicKey } from "@solana/web3.js";
import type { DuelView } from "@/games/trading-duel/useDuelMatch";
import type { HoldemView } from "@/games/holdem/useHoldemMatch";
import type { ArmyAccount, Battle } from "@/games/vanguard/decode";
import type { VanguardView } from "@/games/vanguard/useVanguardMatch";
import type { BurstView } from "@/games/block-puzzle/useBurstMatch";
import { DEMO_ME } from "../../support/data";
import type { GameId } from "@/lib/mock";

/** What the screen-level mocks (leaderboard, queue depth, Backing board, EVM market) return for the current story. */
export interface ScreenData {
  /** Tournament page and top-bar plate: a Tournament running, Ana with a grand prize to claim, the review before the draw, the first Tournament, loading, or failed. */
  tournament?: import("./tournament").TournamentKind;
  /** Backing page: still loading, or the read failed. Default: the demo board. */
  board?: "loading" | "error";
  /** Leaderboard Pool in the top bar: its Gemas (null hides it), and a Match fee landing every `growMs`. */
  pool?: { gemas: number | null; growMs?: number };
  /** Open Queue Matches per Game. */
  queueDepth?: Record<GameId, number>;
  /** The signed-in Player is on a Break or Self-Excluded (pages that offer entries show the notice instead). */
  away?: "break" | "self-exclusion";
  /** Entering through the Queue finds a Match the Player still has to play (nothing new is entered). */
  entered?: "existing";
  /** The 18+ confirmation is still owed: the entry asks for it. Default: already confirmed. */
  age?: "ask";
  /** The Backing Request to open in the Offer drawer (the URL hash). */
  hash?: string;
  /** The URL query (without "?") the page reads from `window.location.search`, e.g. "open=1&game=holdem&need=1000". */
  search?: string;
  /** Block Burst Match: what the driver reports (merged over a "waiting" view). */
  burst?: Partial<BurstView>;
  /** Ethereum / HyperEVM Positions: the Advance on every Position card, and how far an opening Position has got. */
  eth?: { advance?: "open" | "paid"; opening?: "sent" | "delivered" | "recorded" | "arrived" | "failed" };
  /** The bridge's mirror of the EVM vaults' treasuries (Redeem now on ETH and HYPE): enough to pay, nearly empty, or no mirror (old vault). Default: ready. */
  vaultTreasury?: "ready" | "short" | "none";
  /** Hold'em Match: what the driver reports (merged over a "waiting" view). */
  holdem?: Partial<HoldemView>;
  /** Vanguard Match: what the driver reports (merged over a "waiting" view); `later` swaps in a newer Battle after a delay, as the rollup would. */
  vanguard?: Partial<VanguardView> & { later?: { afterMs: number; battle: Battle; army?: ArmyAccount }; refuse?: string };
  /** Trading Duel Match: what the driver reports (merged over a "waiting" view). */
  duel?: Partial<DuelView>;
}

let current: ScreenData = {};
export const screenData = () => current;
export const setScreenData = (d: ScreenData) => {
  current = d;
};

let addedParams: string[] = [];

/** Reads `parameters.screen` before each story renders. Add it to a story file's `decorators`. */
export const withScreen: Decorator = (Story, ctx) => {
  current = (ctx.parameters.screen ?? {}) as ScreenData;
  if (typeof window !== "undefined") {
    const hash = current.hash ? `#${current.hash}` : "";
    // Add the story's params beside Storybook's own (`id`, `viewMode`), and drop the ones the last story added.
    const params = new URLSearchParams(window.location.search);
    for (const k of addedParams) params.delete(k);
    const extra = new URLSearchParams(current.search ?? "");
    addedParams = [...extra.keys()];
    extra.forEach((v, k) => params.set(k, v));
    const search = params.size ? `?${params}` : "";
    if (window.location.hash !== hash || window.location.search !== search) history.replaceState(null, "", `${window.location.pathname}${search}${hash}`);
  }
  return Story();
};

export const demoKey = (n: number) => PublicKey.findProgramAddressSync([Buffer.from(`demo-${n}`)], PublicKey.default)[0].toBase58();

const now = () => Math.floor(Date.now() / 1000);
