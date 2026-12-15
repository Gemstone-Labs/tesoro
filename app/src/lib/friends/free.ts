import type { Move } from "@/games/block-puzzle/engine";

/**
 * A Free Challenge as one Player sees it (server/friends/free.ts). It lives only in the Friends store: no Match account,
 * no Gemas, no TXP and no prize chances, so `entry`, `txp` and `prizeEligible` are fixed.
 */
export interface FreeMatch {
  id: string;
  opener: string;
  guest: string;
  phase: "waiting" | "playing" | "finished" | "cancelled" | "expired";
  /** Empty until the Friend accepts, so nobody can try the pieces first. */
  seed: string;
  /** This Player's own saved moves. */
  moves: Move[];
  /** [opener, guest], each replayed from its move log on the server. */
  scores: [number, number];
  /** Server time the 90 seconds end (0 until accepted) and the server's time now, so a client can count down. */
  ends: number;
  now: number;
  winner: string | null;
  entry: 0;
  txp: 0;
  prizeEligible: false;
}

export type FreeSummary = Pick<FreeMatch, "id" | "opener" | "guest" | "phase">;

export const FREE_PREFIX = "free-";
export const freeHref = (id: string) => `/play/challenge/${FREE_PREFIX}${id}`;
