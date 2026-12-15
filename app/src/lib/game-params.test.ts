import { describe, expect, it } from "vitest";
import { challengeHref, practiceHref } from "./game-params";

describe("challengeHref", () => {
  it("leads to the Challenge route of the Game at the default entry", () => {
    expect(challengeHref("block-puzzle")).toBe("/play/challenge");
    expect(challengeHref("holdem")).toBe("/play/challenge?game=holdem");
    expect(challengeHref("vanguard")).toBe("/play/challenge?game=vanguard");
    expect(challengeHref("trading-duel")).toBe("/play/challenge?game=trading-duel");
  });

  it("Trading Duel links name no asset: it plays SOL only", () => {
    expect(practiceHref("trading-duel")).toBe("/play/practice?game=trading-duel");
  });
});
