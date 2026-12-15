import { describe, expect, it } from "vitest";
import { freeOutcome, type FreeMatch } from "./free";

const match = (over: Partial<FreeMatch>): FreeMatch => ({
  id: "x", opener: "ANA", guest: "BEN", phase: "finished", seed: "7", moves: [], scores: [120, 80], ends: 1, now: 2,
  winner: "ANA", entry: 0, txp: 0, prizeEligible: false, ...over,
});

describe("Free Challenge outcome", () => {
  it("shows both Players the same scores from their own side", () => {
    expect(freeOutcome(match({}), "ANA")).toEqual({ other: "BEN", mine: 120, theirs: 80, headline: "You won" });
    expect(freeOutcome(match({}), "BEN")).toEqual({ other: "ANA", mine: 80, theirs: 120, headline: "You lost" });
  });

  it("calls a tie a draw for both, and names no result before the end", () => {
    const tie = match({ scores: [90, 90], winner: null });
    expect(freeOutcome(tie, "ANA").headline).toBe("Draw");
    expect(freeOutcome(tie, "BEN").headline).toBe("Draw");
    expect(freeOutcome(match({ phase: "playing", winner: null }), "BEN").headline).toBeNull();
  });
});
