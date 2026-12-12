/**
 * What the Tournament page shows before the draw: the prizes the plan would pay at the live TXP total, and a Player's
 * estimated chances. Estimates: the Pool, the Rollover and the TXP total move until the draw, and the chance of any prize
 * treats every prize as an independent draw (the big-prize repeat rule is left out).
 */
import { frozenPrizeMoney, prizePlan, type PrizePlan, type PrizeRules } from "./rules";

export interface LivePrizes {
  /** What the draw would freeze now: Pool and Rollover under the Payout cap. */
  frozen: bigint;
  plan: PrizePlan;
  /** What the plan pays out in prizes: `frozen − remainder`. */
  promised: bigint;
}

/** "Prizes this Tournament": the shared prize-plan code at the live TXP total. */
export function livePrizes(o: { pool: bigint; rollover: bigint; totalTxp: bigint; rules: PrizeRules; maxPayoutPerTxp: bigint }): LivePrizes {
  const frozen = frozenPrizeMoney(o.pool, o.rollover, o.totalTxp, o.maxPayoutPerTxp);
  const plan = prizePlan(frozen, o.totalTxp, o.rules);
  return { frozen, plan, promised: frozen - plan.remainder };
}

/** How many points the plan draws. */
export const drawCount = (plan: PrizePlan) => (plan.grand > 0n ? 1 : 0) + (plan.bigEach > 0n ? plan.bigCount : 0) + plan.smallCount;

export interface Chances {
  /** Estimated chance of the grand prize, 0..1. */
  grand: number;
  /** Estimated chance of at least one prize, 0..1. */
  any: number;
}

/** A Player's estimated chances with `mine` of `total` TXP under `plan`. */
export function chances(mine: bigint, total: bigint, plan: PrizePlan): Chances {
  if (mine <= 0n || total <= 0n) return { grand: 0, any: 0 };
  const share = Number(mine > total ? total : mine) / Number(total);
  const draws = drawCount(plan);
  return { grand: plan.grand > 0n ? share : 0, any: draws === 0 ? 0 : share >= 1 ? 1 : -Math.expm1(draws * Math.log1p(-share)) };
}

/** "1 in 20,000", "4.2%", "under 0.01%": a chance for people. */
export function formatChance(p: number): string {
  if (p <= 0) return "0%";
  if (p >= 0.995) return "almost certain";
  if (p >= 0.01) return `${(p * 100).toFixed(p >= 0.1 ? 0 : 1)}%`;
  const oneIn = Math.round(1 / p);
  return `1 in ${oneIn.toLocaleString("en-US")}`;
}
