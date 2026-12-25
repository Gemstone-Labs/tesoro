import { describe, expect, it } from "vitest";
import { openClaims, claimKey } from "./claims";
import type { PastPrize, PastTournament } from "./view";

const NOW = 2_000_000_000;
const prize = (o: Partial<PastPrize>): PastPrize => ({ kind: "grand", index: 0, arg: 0, number: 1, amount: "118000000", point: null, account: "ana", state: "to-claim", signature: null, ...o });
const past = (n: number, claimUntil: number, prizes: PastPrize[]) => ({ n, claimUntil, prizes }) as PastTournament;

describe("prizes a Player can claim now", () => {
  it("lists only the Player's own unclaimed prizes, the soonest deadline first", () => {
    const view = [past(8, NOW + 900, [prize({ arg: 1 }), prize({ arg: 2, account: "ben" }), prize({ arg: 3, state: "claimed" })]), past(7, NOW + 60, [prize({})])];
    expect(openClaims(view, "ana", NOW).map(({ t, p }) => claimKey(t.n, p.arg))).toEqual(["7:0", "8:1"]);
  });

  it("drops a prize once its claim time ends, though the read still says it is open", () => {
    expect(openClaims([past(7, NOW, [prize({})])], "ana", NOW)).toEqual([]);
  });

  it("has none signed out", () => {
    expect(openClaims([past(7, NOW + 60, [prize({})])], null, NOW)).toEqual([]);
  });
});
