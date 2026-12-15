import type { Move } from "@/games/block-puzzle/engine";

/** One Player's run of a Free Challenge, in milliseconds. */
export const FREE_RUN_MS = 90_000;
export const FREE_RUN_SECONDS = FREE_RUN_MS / 1000;

/**
 * A Free Challenge as one Player sees it (server/friends/free.ts). It lives only in the Friends store: no Match account,
 * no Gemas, no TXP and no prize chances.
 */
export interface FreeChallengeView {
  id: string;
  opener: string;
  guest: string;
  /** "playing" from acceptance until both runs are done ("finished") or a Player let the day run out ("not-played"). */
  phase: "waiting" | "playing" | "finished" | "not-played" | "cancelled" | "expired";
  myRun: FreeRun;
  theirRun: FreeRun;
  /** Empty until this Player taps Play, so nobody can try the pieces first. */
  seed: string;
  /** This Player's own saved moves. */
  moves: Move[];
  /** [opener, guest], each replayed from its move log on the server. The other Player's stays null until the result. */
  scores: [number | null, number | null];
  /** Server time this Player's run ends (0 until they tap Play) and the server's time now, so a client can count down. */
  ends: number;
  /** Server time both Players must have played by: a day after acceptance (0 until then). */
  playBy: number;
  now: number;
  winner: string | null;
}

/** One Player's run: not started, under way, over, or never started before the day ran out. */
export type FreeRun = "ready" | "playing" | "done" | "unplayed";

export type FreeSummary = Pick<FreeChallengeView, "id" | "opener" | "guest" | "phase" | "myRun" | "theirRun">;

/**
 * When this Player's run ends on the page's clock (`performance.now()`, like `sentAt`, when the request that brought `m` went out):
 * the server's time left counted from the send, not the arrival, so the round trip comes off it and the page ends first.
 */
export const pageDeadline = (sentAt: number, m: Pick<FreeChallengeView, "ends" | "now">) => sentAt + m.ends - m.now;

export const FREE_PREFIX = "free-";
export const freeHref = (id: string) => `/play/challenge/${FREE_PREFIX}${id}`;

/** One Player's side of a Free Challenge: the other Player, both scores (null while hidden or unplayed) and the result once it is in. */
export function freeOutcome(
  m: FreeChallengeView,
  me: string,
): { other: string; mine: number | null; theirs: number | null; headline: "You won" | "You lost" | "Draw" | "Not played" | null } {
  const first = m.opener === me;
  const headline =
    m.phase === "not-played" ? "Not played" : m.phase !== "finished" ? null : m.winner === null ? "Draw" : m.winner === me ? "You won" : "You lost";
  return { other: first ? m.guest : m.opener, mine: m.scores[first ? 0 : 1], theirs: m.scores[first ? 1 : 0], headline };
}
