import { describe, expect, it } from "vitest";
import { backedSplit, backerDelta, feeGemas, matchDelta, seatResult, settledOutcome } from "./ledger";
describe("historical settlement", () => {
  it("takes each fee's basis points of the Pot (both entries)", () => {
    expect(feeGemas(1000n, 200, 300)).toBe(100n);
    expect(feeGemas(1000n, 200, 300, 100)).toBe(120n);
  });
});

describe("match outcome (paid entry)", () => {
  const fees = { platformBps: 0, studioBps: 0 };
  it("a public win burns both entries: the winner earns TXP, not Gemas", () => {
    const m = { seat: 0 as const, entry: 5, fees, challenge: false, session: { settled: true, result: "opener" as const } };
    expect(matchDelta(m)).toBe(-5);
    expect(matchDelta({ ...m, seat: 1 })).toBe(-5);
  });
  it("a private win moves the loser's entry to the winner", () => {
    const m = { seat: 0 as const, entry: 5, fees, challenge: true, session: { settled: true, result: "opener" as const } };
    expect(matchDelta(m)).toBe(5);
    expect(matchDelta({ ...m, seat: 1 })).toBe(-5);
  });
  it("a draw or an unsettled Match moves nothing", () => {
    const m = { seat: 0 as const, entry: 5, fees, challenge: false, session: { settled: true, result: "draw" as const } };
    expect(matchDelta(m)).toBe(0);
    expect(matchDelta({ ...m, session: { settled: false, result: "opener" } })).toBe(0);
  });
});

describe("backed settlement", () => {
  const fees = { platformBps: 200, studioBps: 300 };
  const won = { entry: 1000, ...fees, shareBps: 4000, won: true };
  it("returns the Backer's entry first, then splits the surplus after Fees", () => {
    // Pot 2,000, Fees 100 from the loser's 1,000, surplus 900: Player 40% = 360, Backer 540.
    expect(backedSplit(won)).toEqual({
      fees: 100,
      surplus: 900,
      playerShare: 360,
      backerEntryBack: 1000,
      backerSurplus: 540,
      backerNet: 540,
      playerNet: 360,
    });
  });
  it("on a loss the Backer bears the entry and the Player gains nothing", () => {
    const s = backedSplit({ ...won, won: false });
    expect(s.backerNet).toBe(-1000);
    expect(s.playerNet).toBe(0);
  });
  it("the Backer's side of a settled result", () => {
    const m = { entry: 1000, fees, shareBps: 4000, session: { settled: true, result: "opener" as const } };
    expect(backerDelta({ ...m, backerSeat: 0 })).toBe(540);
    expect(backerDelta({ ...m, backerSeat: 1 })).toBe(-1000);
    expect(backerDelta({ ...m, backerSeat: 1, session: { settled: true, result: "draw" } })).toBe(0);
  });
});

describe("seatResult", () => {
  it("has no result before settlement, and a draw for either seat", () => {
    expect(seatResult({ session: { settled: false, result: "opener" } }, 0)).toBeNull();
    expect(seatResult({ session: null, winner: null }, 0)).toBeNull();
    expect(seatResult({ session: null, winner: "joiner" }, 1)).toBe("won");
    expect(seatResult({ session: { settled: true, result: "draw" } }, 1)).toBe("draw");
  });
});

describe("settledOutcome: the result screen never guesses", () => {
  const hd = (winner: "opener" | "joiner" | null, seat: 0 | 1 | null) => ({ session: null, winner, seat });
  it("is null while the winner is not known (a page that found the account already closed)", () => {
    expect(settledOutcome(hd(null, 0), false)).toBeNull();
  });
  it("names the seat's own result once the winner is known", () => {
    expect(settledOutcome(hd("opener", 0), false)).toBe("won");
    expect(settledOutcome(hd("opener", 1), false)).toBe("lost");
    expect(settledOutcome(hd("joiner", 1), false)).toBe("won");
  });
  it("is refunded for a refund and null for a spectator", () => {
    expect(settledOutcome(hd(null, 0), true)).toBe("refunded");
    expect(settledOutcome(hd("opener", null), false)).toBeNull();
  });
});
