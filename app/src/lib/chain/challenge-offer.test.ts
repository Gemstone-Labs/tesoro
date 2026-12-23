import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { challengeOffer } from "./challenge-offer";
import type { ChainMatch } from "./read";

const ANA = "3CypGMXD3iWa4DX9RTnuGH967GBSeL46NaM3CFU9NhJU";
/** Ana's open $5 Challenge, as Ben's page reads it from her link. */
const match = (o: Partial<ChainMatch> = {}): ChainMatch => ({
  id: `${ANA}-3`, opener: ANA, n: 3n, game: "block-puzzle", address: PublicKey.default, status: "open", running: null,
  entry: 5, seat: null, opponent: null, deadline: 0, openedAt: 0, challenge: true, ...o,
} as ChainMatch);

describe("challengeOffer: what a Challenge link shows before anything is spent", () => {
  it("a Challenge sent to another Player says so, and one sent to this Player asks to accept", () => {
    expect(challengeOffer(match({ invited: "someone-else", notInvited: true }))).toEqual({ kind: "gone", problem: "not-invited", text: "This Challenge was sent to another Player. Only they can accept it." });
    expect(challengeOffer(match({ invited: "me", notInvited: false }))).toMatchObject({ kind: "offer" });
    // the opener still goes on to their own Match, and a Challenge that ended says that first
    expect(challengeOffer(match({ invited: "someone-else", notInvited: false, seat: 0 }))).toMatchObject({ kind: "yours" });
    expect(challengeOffer(match({ invited: "someone-else", notInvited: true, status: "refunded" }))).toMatchObject({ problem: "ended" });
  });

  it("an open Challenge from someone else asks to accept, with its entry and who sent it", () => {
    expect(challengeOffer(match())).toEqual({ kind: "offer", game: "block-puzzle", entry: 5, opener: ANA });
  });

  it("names the Game the Challenge was opened in", () => {
    expect(challengeOffer(match({ game: "holdem" }))).toMatchObject({ kind: "offer", game: "holdem" });
    expect(challengeOffer(match({ game: "trading-duel", asset: 0 }))).toMatchObject({ kind: "offer", game: "trading-duel" });
  });

  it("a Player already in the Match goes straight on to it: nothing more to spend", () => {
    expect(challengeOffer(match({ seat: 0 }))).toEqual({ kind: "yours", game: "block-puzzle" });
    expect(challengeOffer(match({ seat: 1, status: "active", game: "holdem" }))).toEqual({ kind: "yours", game: "holdem" });
  });

  it("a link that cannot be accepted says why", () => {
    expect(challengeOffer(null)).toMatchObject({ kind: "gone", text: "This Challenge does not exist." });
    expect(challengeOffer(match({ challenge: false }))).toMatchObject({ kind: "gone", text: "This link is not a Challenge." });
    expect(challengeOffer(match({ status: "active" }))).toMatchObject({ kind: "gone", text: "Someone already joined this Challenge." });
    expect(challengeOffer(match({ status: "refunded" }))).toMatchObject({ kind: "gone", text: "This Challenge has ended." });
  });

  it("a Trading Duel Challenge opened on ETH or HYPE before Trading Duel became SOL only cannot be accepted", () => {
    const duel = (asset: number) => match({ game: "trading-duel", asset });
    expect(challengeOffer(duel(0))).toEqual({ kind: "offer", game: "trading-duel", entry: 5, opener: ANA });
    for (const asset of [1, 2]) expect(challengeOffer(duel(asset))).toMatchObject({ kind: "gone", problem: "asset", text: "Trading Duel plays SOL only now, so this Challenge can't be accepted." });
  });

  it("the Player who sent a retired-asset Challenge still goes on to it (to play it out or take the entry back)", () => {
    expect(challengeOffer(match({ game: "trading-duel", asset: 1, seat: 0 }))).toEqual({ kind: "yours", game: "trading-duel" });
  });
});
