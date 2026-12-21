import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrizeJson } from "@/lib/tournament/notices";

const state = vi.hoisted(() => ({ prizes: null as PrizeJson[] | null, error: false, txp: 500n as bigint | null }));
vi.mock("@/lib/tournament/useAccountPrizes", () => ({ useAccountPrizes: () => ({ prizes: state.prizes, error: state.error, retry: () => {} }) }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ wallet: state.txp === null ? null : { tournament: { n: 7n }, txp: state.txp } }) }));
const { PrizesWon } = await import("./PrizesWon");

const small = (prize: number): PrizeJson => ({ n: 6, kind: "small-paid", prize, amount: "25000000", signature: "s", blockTime: 1 });
const html = (own: boolean, entered = 141) => renderToStaticMarkup(<PrizesWon address="a" own={own} entered={entered} />);

describe("Prizes won", () => {
  beforeEach(() => Object.assign(state, { prizes: [small(1), small(2)], error: false, txp: 500n }));

  it("shows the total with the Gemas entered beside it, and the latest Tournament's prizes", () => {
    const h = html(true);
    expect(h).toContain("$50");
    expect(h).toContain("From 141 Gemas entered");
    expect(h.match(/>\$25</g)).toHaveLength(2);
    expect(h).toContain("Paid to your wallet");
    expect(h).toMatch(/Tournament 7: <b[^>]*>500 TXP<\/b>/);
  });
  it("shows a visitor no TXP balance and no 'your wallet'", () => {
    expect(html(false)).not.toMatch(/500 TXP|your wallet/);
  });
  it("shows two prizes and counts the rest", () => {
    state.prizes = [small(1), small(2), small(3), small(4)];
    const h = html(true);
    expect(h.match(/>\$25</g)).toHaveLength(2);
    expect(h).toContain("and 2 more");
  });
  it("says $0 plainly, with the Gemas entered still there", () => {
    state.prizes = [];
    expect(html(true)).toContain("$0");
    expect(html(true)).toContain("From 141 Gemas entered");
    expect(html(true)).toContain("No prize yet");
  });
  it("does not say 'No prize yet' to a Player whose big prizes were drawn but not claimed", () => {
    const drawn = (n: number): PrizeJson => ({ n, kind: "big-won", prize: 0, amount: null, signature: "s", blockTime: 1 });
    state.prizes = [drawn(7), drawn(3)];
    expect(html(false)).not.toContain("No prize yet");
    expect(html(false)).toContain("2 big prizes drawn, not claimed.");
    state.prizes = [small(1), drawn(3)];
    expect(html(false)).toContain("1 big prize drawn, not claimed.");
  });
  it("never shows $0 when the prizes could not be read", () => {
    Object.assign(state, { prizes: null, error: true });
    expect(html(true)).not.toContain("$0");
    expect(html(true)).toContain("Try again");
  });
});
