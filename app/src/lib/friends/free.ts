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

/** One Player's side of a Free Challenge: the other Player, both scores, and the result once it is finished. */
export function freeOutcome(m: FreeMatch, me: string): { other: string; mine: number; theirs: number; headline: "You won" | "You lost" | "Draw" | null } {
  const first = m.opener === me;
  const headline = m.phase !== "finished" ? null : m.winner === null ? "Draw" : m.winner === me ? "You won" : "You lost";
  return { other: first ? m.guest : m.opener, mine: m.scores[first ? 0 : 1], theirs: m.scores[first ? 1 : 0], headline };
}
