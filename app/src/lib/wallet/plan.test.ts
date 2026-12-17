import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { CoreConfig } from "@/lib/chain/core/state";
import { buyPlan, cashOutPlan, fmtGemasBase, fmtPct, fmtUsd6, parseGemaCount, parseUsdo } from "./plan";

const k = () => Keypair.generate().publicKey;
const config: CoreConfig = {
  usdcMint: k(),
  usdoMint: k(),
  reserve: k(),
  feeAccount: k(),
  purchaseFeeBps: 1_500,
  cashoutFeeBps: 500,
  tournamentSecs: 604_800,
  sealGraceSecs: 3_600,
  latestTournament: 7n,
};
const M = 1_000_000n;

describe("buyPlan", () => {
  it("10 Gemas at 15%: fee $1.50, Pool $8.50, signs the fee shown", () => {
    const p = buyPlan(config, { usdc: 50n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    expect(p.problem).toBeNull();
    expect(p.quote && [fmtUsd6(p.quote.fee), fmtUsd6(p.quote.toPool), p.quote.amount]).toEqual(["$1.50", "$8.50", 10n * M]);
    expect(p.maxFeeBps).toBe(1_500);
  });

  it("20 Gemas: fee $3.00, Pool $17.00", () => {
    const p = buyPlan(config, { usdc: 50n * M, usdo: 0n }, { gemas: 20n, payWith: "usdc" });
    expect(p.quote && [fmtUsd6(p.quote.fee), fmtUsd6(p.quote.toPool)]).toEqual(["$3.00", "$17.00"]);
  });

  it("says plainly when there is not enough of the coin chosen", () => {
    const p = buyPlan(config, { usdc: 4n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    expect(p.problem).toEqual({ kind: "short", coin: "USDC", need: 10n * M, have: 4n * M });
  });

  it("on the test network a wallet short of USDC is topped up for the difference instead of refused", () => {
    const p = buyPlan(config, { usdc: 4n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc", freeUsdc: true });
    expect([p.problem, p.freeUsdc, p.quote?.amount]).toEqual([null, 6n * M, 10n * M]);
    expect(buyPlan(config, { usdc: 0n, usdo: 0n }, { gemas: 10n, payWith: "usdc", freeUsdc: true }).freeUsdc).toBe(10n * M);
  });

  it("free test USDC adds nothing when the wallet has enough, and never covers USDO", () => {
    expect(buyPlan(config, { usdc: 50n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc", freeUsdc: true }).freeUsdc).toBe(0n);
    const usdo = buyPlan(config, { usdc: 0n, usdo: 3n * M }, { gemas: 10n, payWith: "usdo", freeUsdc: true });
    expect([usdo.problem?.kind, usdo.freeUsdc]).toEqual(["short", 0n]);
  });

  it("checks the USDO balance when paying with USDO", () => {
    const p = buyPlan(config, { usdc: 50n * M, usdo: 3n * M }, { gemas: 10n, payWith: "usdo" });
    expect(p.problem).toMatchObject({ kind: "short", coin: "USDO" });
  });

  it("needs at least one Gema, and Tesoro set up", () => {
    expect(buyPlan(config, { usdc: 50n * M, usdo: 0n }, { gemas: 0n, payWith: "usdc" }).problem).toEqual({ kind: "amount" });
    expect(buyPlan(null, { usdc: 50n * M, usdo: 0n }, { gemas: 5n, payWith: "usdc" }).problem).toEqual({ kind: "not-set-up" });
  });
});

describe("cashOutPlan", () => {
  it("100 USDO at 5%: fee $5.00, receive $95.00, signs 95 USDC as the minimum", () => {
    const p = cashOutPlan(config, 100n * M, 100n * M);
    expect(p.problem).toBeNull();
    expect(p.quote && [fmtUsd6(p.quote.fee), fmtUsd6(p.quote.received), p.minReceived, p.amount]).toEqual(["$5.00", "$95.00", 95n * M, 100n * M]);
  });

  it("is not possible under 1 USDO, with a reason", () => {
    expect(cashOutPlan(config, 999_999n, 999_999n).problem).toEqual({ kind: "under-minimum" });
    expect(cashOutPlan(config, 0n, 0n).problem).toEqual({ kind: "under-minimum" });
  });

  it("cannot take out more than the Player has", () => {
    expect(cashOutPlan(config, 50n * M, 20n * M).problem).toEqual({ kind: "short", have: 20n * M });
  });
});

describe("parsing and formatting", () => {
  it("reads whole Gemas only", () => {
    expect([parseGemaCount("10"), parseGemaCount(" 7 "), parseGemaCount("1.5"), parseGemaCount(""), parseGemaCount("-3")]).toEqual([10n, 7n, null, null, null]);
  });
  it("reads USDO to the millionth, no more", () => {
    expect([parseUsdo("12.5"), parseUsdo("100"), parseUsdo("0.000001"), parseUsdo("1.0000001"), parseUsdo("abc")]).toEqual([12_500_000n, 100n * M, 1n, null, null]);
  });
  it("shows dollars with cents, Gemas whole", () => {
    expect([fmtUsd6(0n), fmtUsd6(1_234_500_000n), fmtUsd6(950_000n)]).toEqual(["$0.00", "$1,234.50", "$0.95"]);
    expect(fmtGemasBase(1_234n * M)).toBe("1,234");
  });
  it("shows a fee as a percentage", () => {
    expect([fmtPct(1_500), fmtPct(500), fmtPct(1_250)]).toEqual(["15%", "5%", "12.5%"]);
  });
});
