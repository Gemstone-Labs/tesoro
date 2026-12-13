import type { TournamentStage, TournamentState } from "../chain/core/tournament-state";
import { bigFlag, claimUntil, reviewUntil, sealFrom, smallIsDone } from "../chain/core/tournament-state";
import type { DrawnPrize } from "./draw-check";
import type { PrizePlan } from "./rules";

/**
 * What `/api/tournament` returns and the Tournament page draws. Plain JSON: USDO amounts and TXP are decimal strings of
 * base units (they can pass 2^53), times are unix seconds.
 */

export interface PlanJson {
  grand: string;
  bigEach: string;
  bigCount: number;
  smallPrize: string;
  smallCount: number;
  remainder: string;
}

export interface CurrentTournament {
  n: number;
  stage: TournamentStage;
  start: number;
  end: number;
  /** When sealing may start, review ends, and claims close (0 until known). */
  sealFrom: number;
  reviewUntil: number;
  claimUntil: number;
  totalTxp: string;
  /** The whole Pool and the Rollover's balance now. */
  pool: string;
  rollover: string;
  /** "Prizes this Tournament": what the plan pays at the live total TXP (the Pool plus the Rollover, up to the Payout cap). */
  promised: string;
  /** Pool + Rollover over the Payout cap: carried forward to later Tournaments. */
  carried: string;
  plan: PlanJson;
  /** The Payout cap, USDO base units per TXP. */
  maxPayoutPerTxp: string;
}

export type PrizeState = "paid" | "to-claim" | "claimed" | "rolled-over" | "waiting";

export interface PastPrize {
  kind: "grand" | "big" | "small";
  /** Big prizes count from 0 (big prize 1 is index 0); small prizes from 0. */
  index: number;
  /** The on-chain prize argument: grand 0, big 1..bigCount (`claim_big`), small 0.. (`pay_small`). */
  arg: number;
  /** The prize number in the drawn-point formula. */
  number: number;
  amount: string;
  point: string | null;
  /** The covering record's Account (null with no point). */
  account: string | null;
  state: PrizeState;
  /** The transaction that paid it (or rolled it over), when the history has it. */
  signature: string | null;
}

export interface PastTournament {
  n: number;
  stage: TournamentStage;
  end: number;
  drawnAt: number;
  claimUntil: number;
  totalTxp: string;
  /** The draw's 32 bytes, hex. */
  randomness: string;
  from: "magicblock" | "orao";
  /** ORAO's request account when the draw came from ORAO: its 64 bytes hash to `randomness`. */
  oraoRequest: string | null;
  plan: PlanJson;
  prizes: PastPrize[];
}

export interface TournamentView {
  now: number;
  /** False until the network's Config exists: nothing can be bought and no Tournament can open. */
  setUp: boolean;
  current: CurrentTournament | null;
  /** Drawn Tournaments, newest first. */
  past: PastTournament[];
}

export const planJson = (p: PrizePlan): PlanJson => ({ grand: p.grand.toString(), bigEach: p.bigEach.toString(), bigCount: p.bigCount, smallPrize: p.smallPrize.toString(), smallCount: p.smallCount, remainder: p.remainder.toString() });
export const planOf = (p: PlanJson): PrizePlan => ({ grand: BigInt(p.grand), bigEach: BigInt(p.bigEach), bigCount: p.bigCount, smallPrize: BigInt(p.smallPrize), smallCount: p.smallCount, remainder: BigInt(p.remainder) });

/** Payout transactions by prize, from the history's events (`SmallPrizePaid` and `BigPrizeClaimed` name the prize). */
export interface PayoutTxs {
  small: Map<number, string>;
  big: Map<number, string>;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** A drawn Tournament with each prize's point, covering record, where it went and the transaction that paid it. */
export function pastTournament(t: TournamentState, drawn: DrawnPrize[], payouts: PayoutTxs, now: number): PastTournament {
  const until = claimUntil(t);
  const prizes = drawn.map((p): PastPrize => {
    let state: PrizeState;
    let signature: string | null = null;
    if (p.kind === "small") {
      const done = smallIsDone(t, p.arg);
      state = done ? (p.to === "winner" ? "paid" : "rolled-over") : "waiting";
      signature = payouts.small.get(p.arg) ?? null;
    } else if (bigFlag(t.bigPaid, p.arg)) {
      state = "claimed";
      signature = payouts.big.get(p.arg) ?? null;
    } else if (p.arg < t.bigResolved && bigFlag(t.bigToRollover, p.arg)) {
      state = "rolled-over";
    } else if (p.arg < t.bigResolved && t.stage === "drawn" && now < until) {
      state = "to-claim";
    } else {
      state = t.stage === "drawn" ? "waiting" : "rolled-over";
    }
    return { kind: p.kind, index: p.index, arg: p.arg, number: p.number, amount: p.amount.toString(), point: p.point?.toString() ?? null, account: p.record?.account ?? null, state, signature };
  });
  return {
    n: Number(t.n),
    stage: t.stage,
    end: t.end,
    drawnAt: t.drawnAt,
    claimUntil: until,
    totalTxp: t.totalTxp.toString(),
    randomness: hex(t.randomness),
    from: t.req.asked === "orao" ? "orao" : "magicblock",
    oraoRequest: t.req.asked === "orao" ? t.req.oraoRequest.toBase58() : null,
    plan: planJson(t.plan),
    prizes,
  };
}

/** The current Tournament's times: when each next stage can start. */
export const stageTimes = (t: TournamentState) => ({ sealFrom: sealFrom(t), reviewUntil: t.sealedAt ? reviewUntil(t) : 0, claimUntil: t.drawnAt ? claimUntil(t) : 0 });
