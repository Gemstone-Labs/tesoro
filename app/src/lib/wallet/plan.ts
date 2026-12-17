/**
 * What the Buy Gemas and Cash out sheets show and sign, worked out from the Config and the Player's balances.
 * Every amount is a `bigint` in base units (1 Gema = 1 USDO = 1 USDC = 1,000,000); text is made only at display.
 */
import { cashOutQuote, GEMA, purchaseQuote, USDO, type CashOutQuote, type PurchaseQuote } from "@/lib/chain/core/money";
import type { CoreConfig } from "@/lib/chain/core/state";
import type { PayWith } from "@/lib/chain/core/ix";

export type BuyProblem =
  | { kind: "not-set-up" }
  | { kind: "amount" }
  | { kind: "short"; coin: "USDC" | "USDO"; need: bigint; have: bigint };

export interface BuyPlan {
  quote: PurchaseQuote | null;
  problem: BuyProblem | null;
  /** The Purchase Fee the Player saw: the transaction fails if the fee in force is higher. */
  maxFeeBps: number;
  payWith: PayWith;
  /** Test USDC the server adds before the purchase (the test network gives it free); 0n when the wallet has enough. */
  freeUsdc: bigint;
}

/**
 * `gemas`: whole Gemas to buy (a count, not base units). The Player pays that many dollars and the fee comes out of it.
 * `freeUsdc`: this network's USDC is free test USDC, so a wallet short of it is topped up instead of refused.
 */
export function buyPlan(config: CoreConfig | null, balances: { usdc: bigint; usdo: bigint }, input: { gemas: bigint; payWith: PayWith; freeUsdc?: boolean }): BuyPlan {
  const { payWith } = input;
  const none = { maxFeeBps: 0, payWith, freeUsdc: 0n };
  if (!config) return { ...none, quote: null, problem: { kind: "not-set-up" } };
  const maxFeeBps = config.purchaseFeeBps;
  if (input.gemas < 1n) return { ...none, quote: null, problem: { kind: "amount" }, maxFeeBps };
  const quote = purchaseQuote(input.gemas * GEMA, maxFeeBps);
  const have = payWith === "usdc" ? balances.usdc : balances.usdo;
  const short = have < quote.amount;
  if (short && payWith === "usdc" && input.freeUsdc) return { quote, problem: null, maxFeeBps, payWith, freeUsdc: quote.amount - have };
  const problem: BuyProblem | null = short ? { kind: "short", coin: payWith === "usdc" ? "USDC" : "USDO", need: quote.amount, have } : null;
  return { quote, problem, maxFeeBps, payWith, freeUsdc: 0n };
}

export type CashOutProblem = { kind: "under-minimum" } | { kind: "short"; have: bigint };

export interface CashOutPlan {
  /** USDO to cash out, base units. */
  amount: bigint;
  quote: CashOutQuote | null;
  problem: CashOutProblem | null;
  /** USDC the Player saw they receive: the transaction fails below it. */
  minReceived: bigint;
}

export function cashOutPlan(config: CoreConfig, amount: bigint, usdo: bigint): CashOutPlan {
  if (amount < USDO) return { amount, quote: null, problem: { kind: "under-minimum" }, minReceived: 0n };
  const quote = cashOutQuote(amount, config.cashoutFeeBps);
  return { amount, quote, problem: amount > usdo ? { kind: "short", have: usdo } : null, minReceived: quote.received };
}

/** Whole Gemas typed by the Player, or null when the text is not a whole number. */
export function parseGemaCount(text: string): bigint | null {
  const t = text.trim();
  return /^\d{1,9}$/.test(t) ? BigInt(t) : null;
}

/** USDO typed by the Player, to the millionth, in base units, or null. */
export function parseUsdo(text: string): bigint | null {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text.trim());
  return m ? BigInt(m[1]) * USDO + BigInt((m[2] ?? "").padEnd(6, "0")) : null;
}

/** Base units as the text a field starts with: "100", "12.5", no trailing zeros. */
export function usdoField(base: bigint): string {
  const whole = base / USDO;
  const frac = (base % USDO).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

const grouped = (n: bigint) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Dollars with cents ("$8.50"); the odd sub-cent amount keeps its extra digits instead of rounding away. */
export function fmtUsd6(base: bigint): string {
  const whole = base / USDO;
  const frac = (base % USDO).toString().padStart(6, "0");
  const cents = frac.slice(0, 2);
  const rest = frac.slice(2).replace(/0+$/, "");
  return `$${grouped(whole)}.${cents}${rest}`;
}

/** Whole Gemas of a base-unit amount ("1,234"). */
export const fmtGemasBase = (base: bigint): string => grouped(base / GEMA);

/** A basis-point fee as a Player reads it: 1,500 → "15%", 1,250 → "12.5%". */
export const fmtPct = (bps: number): string => `${Number((bps / 100).toFixed(2))}%`;

/** When a Tournament ends, in the viewer's time ("Dec 15, 18:00"). `endSecs` is unix seconds. */
export const fmtEnds = (endSecs: number): string =>
  new Date(endSecs * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
