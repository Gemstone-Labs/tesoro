import { PHASE, STATUS, type Table } from "./chain";

/** How long the program gives a turn and a shuffle (`TURN_SECS`, `ENTROPY_SECS` in programs/holdem). */
export const TURN_SECS = 30;
export const SHUFFLE_SECS = 60;

/** A time the rollup had reached when it made this table (unix seconds): it sets a deadline at most this long ahead. 0 without one. */
export const madeAfter = (t: Pick<Table, "phase" | "deadline">): number => (t.deadline > 0 ? t.deadline - (t.phase === PHASE.shuffle ? SHUFFLE_SECS : TURN_SECS) : 0);

/** Past the on-chain deadline by this much before the page claims, so a last-moment move does not race it. */
export const CLAIM_MARGIN_MS = 3_000;
/** A claim that did not land is tried again no sooner than this. */
export const CLAIM_RETRY_MS = 5_000;

/**
 * Whether this page should send `claim_timeout` now. The program lets anyone claim once the deadline passes; the page only does
 * it for the opponent's turn (a stalled shuffle is either seat's to claim), never against its own Player. A move by the opponent
 * moves `deadline`, so a table read after it is no longer due. Never while a reveal is owed. Both times are the rollup's
 * (`ChainClock.now`); a last claim in the future was timed before the rollup's clock was known, and holds nothing back.
 */
export function timeoutClaimDue(t: Pick<Table, "status" | "phase" | "toAct" | "deadline" | "revealOwed">, seat: 0 | 1, nowMs: number, lastClaimMs: number): boolean {
  if (t.status !== STATUS.live || t.phase === PHASE.none) return false;
  // A closed street waits for its reveal: nobody is on the clock and the program refuses a claim.
  if (t.revealOwed) return false;
  if (t.phase !== PHASE.shuffle && t.toAct === seat) return false;
  if (nowMs < t.deadline * 1000 + CLAIM_MARGIN_MS) return false;
  return Math.abs(nowMs - lastClaimMs) >= CLAIM_RETRY_MS;
}
