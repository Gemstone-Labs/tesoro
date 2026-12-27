import type { PublicKey } from "@solana/web3.js";
import { claimDue } from "./clock";
import { STATUS, type Battle } from "./decode";
import type { PlayerSigner, TableRef, VanguardChain } from "./chain";

const ALREADY = /AlreadyContributed/;

/**
 * Folds this Player's secret in. It first tries to bundle the randomness request with it: that succeeds for the
 * second contributor, so the request lands the moment both secrets are in. For the first one the request is refused
 * (the other secret is missing), and the plain contribution follows.
 */
export async function contributeBundled(
  vg: Pick<VanguardChain, "contributeEntropy">,
  player: PlayerSigner,
  ref: TableRef,
  seat: 0 | 1,
  oracleQueue?: PublicKey,
): Promise<void> {
  try {
    await vg.contributeEntropy(player, ref, seat, true, oracleQueue);
    return;
  } catch (e) {
    if (ALREADY.test(String(e))) return;
  }
  try {
    await vg.contributeEntropy(player, ref, seat, false, oracleQueue);
  } catch (e) {
    if (!ALREADY.test(String(e))) throw e;
  }
}

/** While the Battle subscription delivers, the Battle is read from the chain only this often. */
export const FALLBACK_READ_MS = 5_000;

/** True when neither the subscription nor a read has produced the Battle for the fallback period. */
export const readDue = (nowMs: number, lastUpdateMs: number, lastReadMs: number, every = FALLBACK_READ_MS): boolean =>
  nowMs - Math.max(lastUpdateMs, lastReadMs) >= every;

/** How long the driver waits between passes: slow while the Match is live (the subscription carries it). */
export const tickDelayMs = (stage: string): number => (stage === "live" ? 5_000 : 1_500);

/**
 * What to send from the Battle already held, without reading anything. All times are the rollup's (`ChainClock.now`); a last send
 * in the future was timed before the rollup's clock was known, and holds nothing back.
 */
export function actionsDue(b: Battle, seenAt: number, nowMs: number, lastResolveMs: number, lastClaimMs: number): { resolve: boolean; claim: boolean } {
  return {
    resolve: b.status === STATUS.live && b.pendingKind !== 0 && Math.abs(nowMs - lastResolveMs) > 600,
    claim: (b.status === STATUS.live || b.status === STATUS.setup) && claimDue(b, seenAt, nowMs) && Math.abs(nowMs - lastClaimMs) > 2_500,
  };
}
