import { describe, expect, it } from "vitest";
import { freeOutcome, pageDeadline, type FreeMatch } from "./free";

const match = (over: Partial<FreeMatch>): FreeMatch => ({
  id: "x", opener: "ANA", guest: "BEN", phase: "finished", myRun: "done", theirRun: "done", seed: "7", moves: [], scores: [120, 80],
  ends: 1, playBy: 3, now: 2, winner: "ANA", entry: 0, txp: 0, prizeEligible: false, ...over,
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
    expect(freeOutcome(match({ phase: "playing", scores: [null, 80], winner: null }), "BEN")).toEqual({ other: "ANA", mine: 80, theirs: null, headline: null });
  });

  it("says Not played for both when a Player let the day run out", () => {
    const late = match({ phase: "not-played", scores: [120, null], winner: null });
    expect(freeOutcome(late, "ANA")).toEqual({ other: "BEN", mine: 120, theirs: null, headline: "Not played" });
    expect(freeOutcome(late, "BEN")).toEqual({ other: "ANA", mine: null, theirs: 120, headline: "Not played" });
  });
});

describe("Free Challenge page clock", () => {
  it("ends the run by the server's time left counted from when the request went out, so a slow answer takes its round trip off", () => {
    // Counting from arrival (3 s) would end at 93 s: past the server's end by the 2 s the answer spent coming back.
    // Sent at 1 s on the page clock; the server started the run at 50 s on its clock and answered then; the answer took 2 s to come back.
    const reply = { ends: 140_000, now: 50_000 };
    expect(pageDeadline(1_000, reply)).toBe(91_000);
  });
});
