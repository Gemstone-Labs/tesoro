import type { PastPrize, PastTournament, TournamentView } from "@/lib/tournament/view";
import { DEMO_ME } from "../../support/data";
import { demoKey } from "./screen";

export type TournamentKind = "live" | "claim" | "review" | "first" | "waiting" | "none" | "not-set-up" | "loading" | "error";

const USDO = 1_000_000n;
const now = () => Math.floor(Date.now() / 1000);
const plan = (pool: bigint) => {
  const smallPrize = 25n * USDO;
  const smallCount = Number((pool / 2n) / smallPrize);
  return { grand: String(pool / 4n), bigEach: String(pool / 40n), bigCount: 10, smallPrize: String(smallPrize), smallCount, remainder: String(pool / 2n - BigInt(smallCount) * smallPrize) };
};
const sig = (i: number) => `${"5".repeat(20)}${String(i).padStart(4, "0")}xQ9dK2mT7vLp3sRb8NcYwZa`;

/** Tournament 6, drawn: Ana (the demo Account) holds the grand prize when `mine`, the rest went to demo Players. */
function past(mine: boolean): PastTournament {
  const p = plan(170_000n * USDO);
  const total = 10_000_000n;
  let seed = 7;
  const point = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return String(BigInt(seed) % total);
  };
  const prizes: PastPrize[] = [];
  prizes.push({ kind: "grand", index: 0, arg: 0, number: 0, amount: p.grand, point: point(), account: mine ? DEMO_ME : demoKey(3), state: mine ? "to-claim" : "claimed", signature: mine ? null : sig(0) });
  for (let i = 0; i < 10; i++) {
    const rolled = i === 4;
    prizes.push({ kind: "big", index: i, arg: i + 1, number: i + 1, amount: p.bigEach, point: point(), account: demoKey(10 + i), state: rolled ? "rolled-over" : i < 6 ? "claimed" : "to-claim", signature: !rolled && i < 6 ? sig(i + 1) : null });
  }
  for (let k = 0; k < p.smallCount; k++) {
    const account = k === 12 || k === 301 ? DEMO_ME : demoKey(100 + (k % 37));
    prizes.push({ kind: "small", index: k, arg: k, number: 11 + k, amount: p.smallPrize, point: point(), account, state: k === 77 ? "rolled-over" : "paid", signature: k === 77 ? null : sig(100 + k) });
  }
  const t = now();
  return { n: 6, stage: "drawn", end: t - 3 * 86_400, drawnAt: t - 2 * 86_400, claimUntil: t + 5 * 86_400, totalTxp: String(total), randomness: "9f3c".repeat(16), from: "magicblock", oraoRequest: null, plan: p, prizes };
}

/** The shape `/api/tournament` returns. The current Tournament is 7, as in the demo wallet (500 TXP). */
export function tournamentView(kind: Exclude<TournamentKind, "loading" | "error">): TournamentView {
  const t = now();
  const pool = 152_480n * USDO;
  const rollover = 4_250n * USDO;
  const current = {
    n: 7, stage: kind === "review" ? ("sealed" as const) : ("running" as const), start: t - 4 * 86_400, end: kind === "review" ? t - 3_000 : t + 2 * 86_400 + 7_380,
    sealFrom: t + 2 * 86_400 + 10_980, reviewUntil: kind === "review" ? t + 3_400 : 0, claimUntil: 0,
    totalTxp: "8730000", pool: String(pool), rollover: String(rollover), promised: String(156_700n * USDO), carried: String(30n * USDO), plan: plan(156_730n * USDO), maxPayoutPerTxp: "19000",
  };
  if (kind === "none" || kind === "not-set-up") return { now: t, setUp: kind === "none", current: null, past: [] };
  if (kind === "waiting") return { now: t, setUp: true, current: { ...current, totalTxp: "0", pool: "0", rollover: "474812500", promised: "0", carried: "0", plan: plan(0n) }, past: [] };
  if (kind === "first") return { now: t, setUp: true, current: { ...current, n: 1, totalTxp: "0", pool: "0", rollover: "0", promised: "0", carried: "0", plan: plan(0n) }, past: [] };
  return { now: t, setUp: true, current, past: [past(kind === "claim")] };
}
