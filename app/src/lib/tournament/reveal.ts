import type { PastPrize, PastTournament, PrizeState } from "./view";
import { prizeName } from "./words";

/** What the reveal shows for a recorded draw: grand prize first, then the big prizes, then the small prizes as one count. */

export type AwardStatus = "paid" | "pending" | "rolled-over";

export interface RevealAward {
  name: string;
  amount: string;
  point: string | null;
  /** The Account the drawn point landed on (null when the point found no one). */
  account: string | null;
  mine: boolean;
  status: AwardStatus;
  state: PrizeState;
}

export type RevealStep =
  | { id: "grand"; awards: RevealAward[] }
  | { id: "big"; awards: RevealAward[] }
  | { id: "small"; count: number; size: string; paid: number; pending: number; rolledOver: number; mine: number };

const STATUS_OF: Record<PrizeState, AwardStatus> = {
  paid: "paid",
  claimed: "paid",
  "to-claim": "pending",
  waiting: "pending",
  "rolled-over": "rolled-over",
};

export const statusOf = (state: PrizeState): AwardStatus => STATUS_OF[state];

const award = (p: PastPrize, me: string | null): RevealAward => ({
  name: prizeName(p),
  amount: p.amount,
  point: p.point,
  account: p.account,
  mine: !!me && p.account === me && statusOf(p.state) !== "rolled-over",
  status: statusOf(p.state),
  state: p.state,
});

export function buildReveal(t: Pick<PastTournament, "prizes">, me: string | null): RevealStep[] {
  const grand = t.prizes.filter((p) => p.kind === "grand").sort((a, b) => a.index - b.index);
  const big = t.prizes.filter((p) => p.kind === "big").sort((a, b) => a.index - b.index);
  const small = t.prizes.filter((p) => p.kind === "small");
  const steps: RevealStep[] = [];
  if (grand.length > 0) steps.push({ id: "grand", awards: grand.map((p) => award(p, me)) });
  if (big.length > 0) steps.push({ id: "big", awards: big.map((p) => award(p, me)) });
  if (small.length > 0) {
    const status = small.map((p) => statusOf(p.state));
    steps.push({
      id: "small",
      count: small.length,
      size: small[0].amount,
      paid: status.filter((s) => s === "paid").length,
      pending: status.filter((s) => s === "pending").length,
      rolledOver: status.filter((s) => s === "rolled-over").length,
      mine: me ? small.filter((p) => p.account === me && statusOf(p.state) !== "rolled-over").length : 0,
    });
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
    } else {
      for (const a of s.awards) {
        if (!a.mine) continue;
        count += 1;
        total += BigInt(a.amount);
      }
    }
  }
  return { count, total };
}
