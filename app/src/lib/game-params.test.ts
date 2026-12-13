import { describe, expect, it } from "vitest";
import { assetFromParam, challengeHref } from "./game-params";

describe("Trading Duel assets", () => {
  it("defaults to SOL", () => {
    expect(assetFromParam("nonsense")).toBe(0);
  });
});

describe("challengeHref", () => {
  it("leads to the Challenge route of the Game at the default entry", () => {
    expect(challengeHref("block-puzzle")).toBe("/play/challenge");
    expect(challengeHref("holdem")).toBe("/play/challenge?game=holdem");
    expect(challengeHref("vanguard")).toBe("/play/challenge?game=vanguard");
    expect(challengeHref("trading-duel", 1)).toBe("/play/challenge?game=trading-duel&asset=eth");
  });
});
