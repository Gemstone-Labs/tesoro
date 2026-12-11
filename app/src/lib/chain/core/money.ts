/**
 * Buying Gemas and cashing USDO out: the quotes a Player sees before signing, bit for bit the core's
 * (`programs/tesoro_core/src/ledger/money.rs`). Fees round up, so no amount is fee-free.
 * Every amount is a `bigint` in base units: 1 Gema = 1 USDO = 1 USDC = 1,000,000.
 */
import { GEMA, USDO } from "@/lib/tournament/rules";

export { GEMA, USDO };

const BPS = 10_000n;

/** `ceil(amount × bps / 10,000)`. */
export const feeCeil = (amount: bigint, bps: number): bigint => (amount * BigInt(bps) + BPS - 1n) / BPS;

export interface PurchaseQuote {
  amount: bigint;
  /** The Purchase Fee, in USDC (or the USDO it burns). */
  fee: bigint;
  /** What goes into this Tournament's Pool. */
  toPool: bigint;
}

/** A purchase of `amount` Gemas (base units, whole Gemas, at least one) at the Purchase Fee `feeBps`. */
export function purchaseQuote(amount: bigint, feeBps: number): PurchaseQuote {
  if (amount < GEMA || amount % GEMA !== 0n) throw new Error("Gemas are bought in whole Gemas, at least one.");
  const fee = feeCeil(amount, feeBps);
  return { amount, fee, toPool: amount - fee };
}

export interface CashOutQuote {
  amount: bigint;
  /** The Cash-out Fee, in USDC. */
  fee: bigint;
  /** USDC the Player receives: what they sign as `min_received`. */
  received: bigint;
}

/** A cash-out of `amount` USDO (base units, at least 1 USDO) at the Cash-out Fee `feeBps`. */
export function cashOutQuote(amount: bigint, feeBps: number): CashOutQuote {
  if (amount < USDO) throw new Error("You can cash out 1 USDO or more.");
  const fee = feeCeil(amount, feeBps);
  return { amount, fee, received: amount - fee };
}
