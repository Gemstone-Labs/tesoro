/**
 * Paid-entry Tournament rules, bit for bit the same as `crates/tournament_rules`
 * (checked by `rules.test.ts` against that crate's `tests/vectors.json`).
 * Every amount is a `bigint` in base units: 1 Gema = 1 USDO = 1 USDC = 1,000,000.
 */

export const USDO = 1_000_000n;

/** One Gema in base units: the same scale as USDO and USDC. */
export const GEMA = 1_000_000n;

const U64_MAX = 2n ** 64n - 1n;
const fitsU64 = (n: bigint) => (n <= U64_MAX ? n : null);

/** TXP a public Match winner earns per whole Gema of their entry. */
export const TXP_PER_GEMA_ENTERED = 100n;

/** TXP handed out per Gema burned: half of a winner's, since a head-to-head Match burns two entries. */
export const TXP_PER_GEMA_BURNED = TXP_PER_GEMA_ENTERED / 2n;

export const MAX_BIG_PRIZES = 10;
export const MAX_SMALL_PRIZES = 4_096;

/** TXP a public Match winner earns; `null` when it would not fit in a u64 (the program refuses it). */
export function publicWinTxp(entryGemas: bigint): bigint | null {
  return fitsU64(entryGemas * TXP_PER_GEMA_ENTERED);
}

export const RAILCAR_SHARES_BPS: readonly (readonly bigint[])[] = [[10_000n], [7_000n, 3_000n], [6_000n, 2_500n, 1_500n]];

/**
 * TXP for each placed Railcar Player, last off first: 50 TXP per Gema aboard at departure,
 * split 60/25/15 (70/30, 100), each share rounded down, the leftover to the last off.
 * Nobody placed (nobody Jumped) means a refund: no TXP. `null` when the budget would not fit in a u64.
 */
export function railcarTxp(seats: number, entryGemas: bigint, placed: number): bigint[] | null {
  const places = Math.min(placed, 3);
  if (places <= 0) return [];
  const budget = fitsU64(BigInt(seats) * entryGemas * TXP_PER_GEMA_BURNED);
  if (budget === null) return null;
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

export type PlanError = "SharesNot100Percent" | "TooManyBigPrizes" | "SmallPrizeTooSmall" | "TooManySmallPrizes" | "Overflow";

const wholeUpTo = (max: number) => (n: number) => Number.isInteger(n) && n >= 0 && n <= max;

/** The program's bounds on prize rules; `null` when they hold. */
export function validateRules(rules: PrizeRules): PlanError | null {
  const fieldsFit = [rules.grandBps, rules.bigBps, rules.smallBps].every(wholeUpTo(0xffff)) && wholeUpTo(0xff)(rules.bigCount) && wholeUpTo(0xffff_ffff)(rules.maxSmall);
  if (!fieldsFit || rules.smallPrize < 0n || rules.smallPrize > U64_MAX) return "Overflow";
  if (rules.grandBps + rules.bigBps * rules.bigCount + rules.smallBps !== 10_000) return "SharesNot100Percent";
  if (rules.bigCount > MAX_BIG_PRIZES) return "TooManyBigPrizes";
  if (rules.smallPrize < USDO) return "SmallPrizeTooSmall";
  if (rules.maxSmall > MAX_SMALL_PRIZES) return "TooManySmallPrizes";
  return null;
}

/**
 * What a Tournament's draw freezes (the Payout cap): the Pool and the Rollover together, but no more than
 * `maxPayoutPerTxp` USDO base units per TXP. No TXP freezes nothing.
 */
export function frozenPrizeMoney(pool: bigint, rollover: bigint, totalTxp: bigint, maxPayoutPerTxp: bigint): bigint {
  const available = pool + rollover;
  const cap = totalTxp * maxPayoutPerTxp;
  const frozen = available < cap ? available : cap;
  return frozen > U64_MAX ? U64_MAX : frozen;
}

/**
 * Plans the prizes for `frozen` USDO base units over `totalTxp`. Small prizes are `smallPrize` each, up to `maxSmall`;
 * when more would fit, each of the `maxSmall` grows to the small share divided among them, rounded down to whole USDO. With no TXP nothing is drawn and the whole amount
 * rolls over. Throws a `PlanError` name when the rules are out of bounds.
 */
export function prizePlan(frozen: bigint, totalTxp: bigint, rules: PrizeRules): PrizePlan {
  const error = validateRules(rules);
  if (error) throw new Error(error);
  if (totalTxp === 0n) return { grand: 0n, bigEach: 0n, bigCount: 0, smallPrize: rules.smallPrize, smallCount: 0, remainder: frozen };
  const share = (bps: number) => (frozen * BigInt(bps)) / 10_000n;
  const grand = share(rules.grandBps);
  const bigEach = share(rules.bigBps);
  const smallShare = share(rules.smallBps);
  const maxSmall = BigInt(rules.maxSmall);
  const fits = smallShare / rules.smallPrize;
  // When the count limit binds, the limit's prizes share the small share in whole USDO.
  const binds = maxSmall > 0n && fits > maxSmall;
  const grown = binds ? (smallShare / maxSmall / USDO) * USDO : 0n;
  const smallPrize = binds && grown > rules.smallPrize ? grown : rules.smallPrize;
  const smallCount = Number(fits < maxSmall ? fits : maxSmall);
  const promised = grand + bigEach * BigInt(rules.bigCount) + smallPrize * BigInt(smallCount);
  return { grand, bigEach, bigCount: rules.bigCount, smallPrize, smallCount, remainder: frozen - promised };
}

export type Prize = { kind: "grand" | "big" | "small"; index: number };

/** The prize number the drawn point hashes: grand 0, big 1..bigCount, then small; `null` for a prize the plan does not promise. */
export function prizeNumber(plan: PrizePlan, prize: Prize): number | null {
  if (prize.kind === "grand") return plan.grand > 0n ? 0 : null;
  if (prize.kind === "big") return prize.index < plan.bigCount && plan.bigEach > 0n ? 1 + prize.index : null;
  return prize.index < plan.smallCount ? 1 + plan.bigCount + prize.index : null;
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

export type DrawProvider = "magicblock" | "orao";

/** A MagicBlock window (its queue drops a request after 120 s), an ORAO window, and MagicBlock's hour alone. */
export const MAGICBLOCK_WINDOW_SECS = 150n;
export const ORAO_WINDOW_SECS = 600n;
export const MAGICBLOCK_ONLY_SECS = 3_600n;

const I64_MAX = 2n ** 63n - 1n;

/** One answer window of a draw: at most one request, to its provider; `end` is seconds after the draw's start (exclusive). */
export interface DrawWindow {
  index: bigint;
  provider: DrawProvider;
  end: bigint;
}

/**
 * The window `elapsed` seconds after the draw started: MagicBlock's first hour in 150 s windows, then (with a backup)
 * ORAO 600 s and MagicBlock 150 s in turn; without one, MagicBlock keeps 150 s windows. `null` before the start or past i64.
 */
export function drawWindow(elapsed: bigint, backup: boolean): DrawWindow | null {
  if (elapsed < 0n) return null;
  const fits = (w: DrawWindow) => (w.end <= I64_MAX ? w : null);
  if (!backup || elapsed < MAGICBLOCK_ONLY_SECS) {
    const index = elapsed / MAGICBLOCK_WINDOW_SECS;
    return fits({ index, provider: "magicblock", end: (index + 1n) * MAGICBLOCK_WINDOW_SECS });
  }
  const pair = ORAO_WINDOW_SECS + MAGICBLOCK_WINDOW_SECS;
  const k = elapsed - MAGICBLOCK_ONLY_SECS;
  const [j, r] = [k / pair, k % pair];
  const pairStart = MAGICBLOCK_ONLY_SECS + j * pair;
  const index = MAGICBLOCK_ONLY_SECS / MAGICBLOCK_WINDOW_SECS + 2n * j;
  return r < ORAO_WINDOW_SECS
    ? fits({ index, provider: "orao", end: pairStart + ORAO_WINDOW_SECS })
    : fits({ index: index + 1n, provider: "magicblock", end: pairStart + pair });
}
