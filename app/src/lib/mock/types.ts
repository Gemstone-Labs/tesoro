/**
 * Types are named after CONTEXT.md terms so real data can replace the mock
 * without renaming anything in the UI.
 */

export type Chain = "SOL" | "ETH" | "HYPE";
/** Each Position's asset is the native asset of its chain. */
export type Asset = Chain;
export type GameId = "block-puzzle" | "holdem" | "trading-duel" | "vanguard";
/** One of the active cluster's entry sizes (src/lib/cluster-settings.ts). */
export type EntrySize = number;

export interface Account {
  id: string;
  displayName: string;
  /** Null until the embedded wallet exists (a moment after first sign-in) or while signed out. */
  addresses: { solana: string | null };
}

export type MatchResult = "won" | "lost" | "draw" | "no-show" | "refunded";

export interface Match {
  id: string;
  game: GameId;
  entry: EntrySize;
  opponent: string;
  result: MatchResult;
  /** Gemas gained (+) or lost (-) at settlement, after Fees. */
  gemasDelta: number;
  seed: string;
  playedAt: string;
  backed: boolean;
}
