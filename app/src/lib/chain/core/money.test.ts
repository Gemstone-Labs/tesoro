import { describe, expect, it } from "vitest";
import { GEMA, cashOutQuote, purchaseQuote } from "./money";

// Expected values from the spec's worked example and the core's tested deltas (programs/tesoro_core/src/ledger/money.rs).
describe("purchaseQuote", () => {
  it("keeps 15% of a 20-Gema purchase and sends the rest to the Pool", () => {
    expect(purchaseQuote(20n * GEMA, 1_500)).toEqual({ amount: 20_000_000n, fee: 3_000_000n, toPool: 17_000_000n });
  });
  it("rounds the fee up, so no purchase is fee-free", () => {
    // 1 Gema at 0.01%: 100 base units exactly; 1 Gema at 0.03%: 300.
    expect(purchaseQuote(GEMA, 1).fee).toBe(100n);
    expect(purchaseQuote(3n * GEMA, 1)).toEqual({ amount: 3_000_000n, fee: 300n, toPool: 2_999_700n });
    expect(purchaseQuote(GEMA, 3_333).fee).toBe(333_300n);
  });
  it("refuses anything but whole Gemas, at least one", () => {
    expect(() => purchaseQuote(0n, 1_500)).toThrow(/whole/);
    expect(() => purchaseQuote(GEMA + 1n, 1_500)).toThrow(/whole/);
  });
});

describe("cashOutQuote", () => {
  it("pays 95 USDC for 100 USDO at a 5% Cash-out Fee", () => {
    expect(cashOutQuote(100_000_000n, 500)).toEqual({ amount: 100_000_000n, fee: 5_000_000n, received: 95_000_000n });
  });
  it("rounds the fee up", () => {
    expect(cashOutQuote(1_000_001n, 500)).toEqual({ amount: 1_000_001n, fee: 50_001n, received: 950_000n });
  });
  it("refuses less than 1 USDO", () => {
    expect(() => cashOutQuote(999_999n, 500)).toThrow(/1 USDO/);
  });
});
