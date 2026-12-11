import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { matchDelta, matchFee, settledOutcome } from "./ledger";
import { chainMatchFromPage } from "./read";
import type { MatchPage } from "@/server/history/reads";

// A closed $5 Match as the history keeps it (parties from server/history/ingest.ts partiesOf).
const [ana, ben] = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
const page = (o: { private: boolean; kind?: number }): MatchPage => {
  const win = (o.kind ?? 0) === 0;
  const party = (account: string, side: 0 | 1, result: string, delta: number) => ({ account, role: "player" as const, side, result, delta, backingOther: null, shareBps: null });
  return {
    id: `${ana}-3`,
    game: "block-puzzle",
    entry: 5,
    status: win || o.kind === 2 ? "settled" : "refunded",
    kind: o.kind ?? 0,
    challenge: o.private,
    asset: 0,
    openedAt: 1_791_200_000_000,
    settledAt: 1_791_200_300_000,
    sides: [{ player: ana, funder: ana }, { player: ben, funder: ben }],
    winnerSide: win ? 0 : null,
    winner: win ? ana : null,
    loser: win ? ben : null,
    points: win && !o.private ? 500 : 0,
    season: 1,
    fees: { platform: 0, studio: 0, leaderboard: 0 },
    chunks: 0,
    scores: [400, 210],
    parties: win ? [party(ana, 0, "won", o.private ? 5 : -5), party(ben, 1, "lost", -5)] : [party(ana, 0, "draw", 0), party(ben, 1, "draw", 0)],
  };
};
const as = (p: MatchPage, who: string) => chainMatchFromPage(p, new PublicKey(who))!;

describe("a closed Match shows what the chain settled, from the history row", () => {
  it("a public win: both entries burned, the winner has 500 TXP, no fee", () => {
    expect([matchDelta(as(page({ private: false }), ana)), as(page({ private: false }), ana).settled?.txp]).toEqual([-5, 500]);
    expect([matchDelta(as(page({ private: false }), ben)), as(page({ private: false }), ben).settled?.txp]).toEqual([-5, 0]);
    expect(matchFee(as(page({ private: false }), ana))).toBe(0);
  });
  it("a private win: the winner takes the loser's entry, no TXP", () => {
    expect([matchDelta(as(page({ private: true }), ana)), as(page({ private: true }), ana).settled?.txp]).toEqual([5, 0]);
    expect(matchDelta(as(page({ private: true }), ben))).toBe(-5);
  });
  it("a draw moves nothing", () => {
    expect(matchDelta(as(page({ private: false, kind: 2 }), ana))).toBe(0);
  });
  it("a draw of a Game with no session (Hold'em, Trading Duel, Vanguard) reads as a draw, so its Result shows", () => {
    const drawn = as({ ...page({ private: false, kind: 2 }), scores: null } as MatchPage, ana);
    expect(drawn.winner).toBe("draw");
    expect(settledOutcome(drawn, false)).toBe("draw");
  });
});
