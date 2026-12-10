/**
 * Paid-entry Tournament rules, bit for bit the same as `crates/tournament_rules`
 * (checked by `rules.test.ts` against that crate's `tests/vectors.json`).
 * Every amount is a `bigint` in base units: 1 Gema = 1 USDO = 1 USDC = 1,000,000.
 */

export const USDO = 1_000_000n;

/** TXP a public Match winner earns per whole Gema of their entry. */
export const TXP_PER_GEMA_ENTERED = 100n;

/** TXP handed out per Gema burned: half of a winner's, since a head-to-head Match burns two entries. */
export const TXP_PER_GEMA_BURNED = TXP_PER_GEMA_ENTERED / 2n;

export const MAX_BIG_PRIZES = 10;
export const MAX_SMALL_PRIZES = 4_096;

export function publicWinTxp(entryGemas: bigint): bigint {
  return entryGemas * TXP_PER_GEMA_ENTERED;
}

const RAILCAR_SHARES_BPS: readonly (readonly bigint[])[] = [[10_000n], [7_000n, 3_000n], [6_000n, 2_500n, 1_500n]];

/**
 * TXP for each placed Railcar Player, last off first: 50 TXP per Gema aboard at departure,
 * split 60/25/15 (70/30, 100), each share rounded down, the leftover to the last off.
 * Nobody placed (nobody Jumped) means a refund: no TXP.
 */
export function railcarTxp(seats: number, entryGemas: bigint, placed: number): bigint[] {
  const places = Math.min(placed, 3);
  if (places <= 0) return [];
  const budget = BigInt(seats) * entryGemas * TXP_PER_GEMA_BURNED;
  const txp = RAILCAR_SHARES_BPS[places - 1].map((bps) => (budget * bps) / 10_000n);
  txp[0] += budget - txp.reduce((a, b) => a + b, 0n);
  return txp;
}

export type PrizeRules = {
  grandBps: number;
  bigCount: number;
  bigBps: number;
  smallBps: number;
  smallPrize: bigint;
  maxSmall: number;
};

export type PrizePlan = {
  grand: bigint;
  bigEach: bigint;
  bigCount: number;
  smallPrize: bigint;
  smallCount: number;
  /** Frozen amount minus every promised prize: goes to the Rollover. */
  remainder: bigint;
};

export type PlanError = "SharesNot100Percent" | "TooManyBigPrizes" | "SmallPrizeTooSmall" | "TooManySmallPrizes";

/** The program's bounds on prize rules; `null` when they hold. */
export function validateRules(rules: PrizeRules): PlanError | null {
  if (rules.grandBps + rules.bigBps * rules.bigCount + rules.smallBps !== 10_000) return "SharesNot100Percent";
  if (rules.bigCount > MAX_BIG_PRIZES) return "TooManyBigPrizes";
  if (rules.smallPrize < USDO) return "SmallPrizeTooSmall";
  if (rules.maxSmall > MAX_SMALL_PRIZES) return "TooManySmallPrizes";
  return null;
}

/** Plans the prizes for `frozen` USDO base units. Throws a `PlanError` name when the rules are out of bounds. */
export function prizePlan(frozen: bigint, rules: PrizeRules): PrizePlan {
  const error = validateRules(rules);
  if (error) throw new Error(error);
  const share = (bps: number) => (frozen * BigInt(bps)) / 10_000n;
  const grand = share(rules.grandBps);
  const bigEach = share(rules.bigBps);
  const fits = share(rules.smallBps) / rules.smallPrize;
  const smallCount = Number(fits < BigInt(rules.maxSmall) ? fits : BigInt(rules.maxSmall));
  const promised = grand + bigEach * BigInt(rules.bigCount) + rules.smallPrize * BigInt(smallCount);
  return { grand, bigEach, bigCount: rules.bigCount, smallPrize: rules.smallPrize, smallCount, remainder: frozen - promised };
}

export const DRAW_DOMAIN = new TextEncoder().encode("tesoro-draw-v1");

const le = (value: bigint, size: number) => {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = Number((value >> BigInt(8 * i)) & 0xffn);
  return out;
};

/** `domain ‖ program id ‖ tournament (u64 LE) ‖ randomness ‖ prize (u32 LE) ‖ attempt (u32 LE)`: hash it with sha256. */
export function drawnPointPreimage(programId: Uint8Array, tournament: bigint, randomness: Uint8Array, prize: number, attempt: number): Uint8Array {
  const parts = [DRAW_DOMAIN, programId, le(tournament, 8), randomness, le(BigInt(prize), 4), le(BigInt(attempt), 4)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The point on the TXP line a prize lands on, from the sha256 digest of its preimage; `null` when there is no TXP. */
export function drawnPoint(digest: Uint8Array, totalTxp: bigint): bigint | null {
  if (totalTxp === 0n) return null;
  let low = 0n;
  for (let i = 15; i >= 0; i--) low = (low << 8n) | BigInt(digest[i]);
  return low % totalTxp;
}
