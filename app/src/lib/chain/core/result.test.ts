import { describe, expect, it } from "vitest";
import { matchResult } from "./result";

// The spec's result table (paid entry, "Matches") with the worked example's $5 entries.
describe("matchResult", () => {
  it("a public win burns both entries and gives the winner 100 TXP per Gema", () => {
    expect(matchResult({ kind: { Win: { winner: 0 } }, private: false, entry: 5, seat: 0 })).toEqual({ status: "settled", winner: "opener", delta: -5, txp: 500 });
    expect(matchResult({ kind: { Win: { winner: 0 } }, private: false, entry: 5, seat: 1 })).toEqual({ status: "settled", winner: "opener", delta: -5, txp: 0 });
  });

  it("a private win moves the loser's entry to the winner, with no TXP", () => {
    expect(matchResult({ kind: { Win: { winner: 1 } }, private: true, entry: 5, seat: 1 })).toEqual({ status: "settled", winner: "joiner", delta: 5, txp: 0 });
    expect(matchResult({ kind: { Win: { winner: 1 } }, private: true, entry: 5, seat: 0 })).toEqual({ status: "settled", winner: "joiner", delta: -5, txp: 0 });
  });

  it("a draw gives both entries back", () => {
    expect(matchResult({ kind: { Draw: {} }, private: false, entry: 10, seat: 0 })).toEqual({ status: "settled", winner: "draw", delta: 0, txp: 0 });
  });

  it("every outcome with no winner is a refund", () => {
    for (const kind of [{ NoShow: {} }, { Cancelled: {} }, { Abandoned: {} }, { GameUpgraded: {} }, { ByGame: {} }]) {
      expect(matchResult({ kind, private: false, entry: 1, seat: 0 })).toEqual({ status: "refunded", winner: null, delta: 0, txp: 0 });
    }
  });

  it("an onlooker sees the result with no change of their own", () => {
    expect(matchResult({ kind: { Win: { winner: 0 } }, private: false, entry: 5, seat: null })).toEqual({ status: "settled", winner: "opener", delta: 0, txp: 0 });
  });

  it("reads Anchor's camelCase variants too", () => {
    expect(matchResult({ kind: { win: { winner: 1 } }, private: false, entry: 1, seat: 1 }).txp).toBe(100);
    expect(matchResult({ kind: { noShow: {} }, private: false, entry: 1, seat: 1 }).status).toBe("refunded");
  });
});
