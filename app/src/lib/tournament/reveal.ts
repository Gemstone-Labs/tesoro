import type { DrawnPrize } from "./draw-check";
import type { PastPrize, PrizeState } from "./view";
import { prizeName } from "./words";

/** What the reveal shows for a recorded draw: grand prize first, then the big prizes, then the small prizes as one count. */

/** Drawn: chosen, payout not yet sent. Pending: waiting for the winner's claim. */
export type AwardStatus = "drawn" | "pending" | "paid" | "rolled-over";

export interface RevealAward {
  name: string;
  amount: string;
  /** The Account the drawn point landed on (null when the point found no one). */
  account: string | null;
  mine: boolean;
  status: AwardStatus;
  state: PrizeState;
}

export type RevealStep =
  | { id: "grand"; awards: RevealAward[] }
  | { id: "big"; awards: RevealAward[] }
  | { id: "small"; count: number; size: string; counts: Record<AwardStatus, number>; mine: number };

const STATUS_OF: Record<PrizeState, AwardStatus> = {
  paid: "paid",
  claimed: "paid",
  "to-claim": "pending",
  waiting: "drawn",
  "rolled-over": "rolled-over",
};

export const statusOf = (state: PrizeState): AwardStatus => STATUS_OF[state];

const isMine = (p: PastPrize, me: string | null) => !!me && p.account === me && statusOf(p.state) !== "rolled-over";

/**
 * The prizes exactly as the browser's check recomputed them: who and how much come from `drawn`, only the payout state from
 * the page's list (the check does not cover payouts). Call it with a passing check's `drawn`.
 */
export function verifiedPrizes(listed: PastPrize[], drawn: DrawnPrize[]): PastPrize[] {
  const byNumber = new Map(listed.map((p) => [p.number, p]));
  return drawn.map((d) => {
    const l = byNumber.get(d.number);
    return {
      kind: d.kind,
      index: d.index,
      arg: d.arg,
      number: d.number,
      amount: d.amount.toString(),
      point: d.point.toString(),
      account: d.record?.account ?? null,
      state: l?.state ?? "waiting",
      signature: l?.signature ?? null,
    };
  });
}

export function buildReveal(prizes: PastPrize[], me: string | null): RevealStep[] {
  const ordered = [...prizes].sort((a, b) => a.number - b.number);
  const award = (p: PastPrize): RevealAward => ({ name: prizeName(p), amount: p.amount, account: p.account, mine: isMine(p, me), status: statusOf(p.state), state: p.state });
  const grand = ordered.filter((p) => p.kind === "grand");
  const big = ordered.filter((p) => p.kind === "big");
  const small = ordered.filter((p) => p.kind === "small");
  const steps: RevealStep[] = [];
  if (grand.length > 0) steps.push({ id: "grand", awards: grand.map(award) });
  if (big.length > 0) steps.push({ id: "big", awards: big.map(award) });
  if (small.length > 0) {
    const counts: Record<AwardStatus, number> = { drawn: 0, pending: 0, paid: 0, "rolled-over": 0 };
    for (const p of small) counts[statusOf(p.state)] += 1;
    steps.push({ id: "small", count: small.length, size: small[0].amount, counts, mine: small.filter((p) => isMine(p, me)).length });
  }
  return steps;
}

/** The viewer's own prizes across the whole draw: drives the "You won" moment. */
export function myAwards(steps: RevealStep[]): { count: number; total: bigint } {
  let count = 0;
  let total = 0n;
  for (const s of steps) {
    if (s.id === "small") {
      count += s.mine;
      total += BigInt(s.size) * BigInt(s.mine);
      continue;
    }
    for (const a of s.awards.filter((x) => x.mine)) {
      count += 1;
      total += BigInt(a.amount);
    }
  }
  return { count, total };
}

/** The words above the viewer's total in the "You won" moment, or null when nothing in the draw is theirs. */
export function wonWords(steps: RevealStep[]): string | null {
  const { count } = myAwards(steps);
  if (count === 0) return null;
  if (count > 1) return `You won ${count} prizes:`;
  const grand = steps.some((s) => s.id === "grand" && s.awards.some((a) => a.mine));
  const big = steps.some((s) => s.id === "big" && s.awards.some((a) => a.mine));
  return grand ? "You won the grand prize:" : big ? "You won a big prize:" : "You won a prize:";
}
