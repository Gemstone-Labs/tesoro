import { placeSharesBps } from "@/games/railcar/engine";
import type { BackedGame } from "./games";

const ENTRY = 100n;

// The Backing page's example still uses the pre-paid-entry Pot rules (Backing leaves with ticket 06; the car itself no longer pays Gemas).
function planPayout(a: { entry: bigint; seated: number; shares: number[]; refunded: bigint; platformBps: number; studioBps: number; leaderboardBps: number }): { won: bigint[] } {
  const forfeited = BigInt(a.seated - a.shares.length) * a.entry - a.refunded;
  const pot = BigInt(a.seated) * a.entry - a.refunded;
  const fee = (bps: number) => (pot * BigInt(bps)) / 10_000n;
  const total = fee(a.platformBps + a.studioBps + a.leaderboardBps);
  const room = forfeited - total > 0n ? forfeited - total : 0n;
  const won = a.shares.map((x) => (room * BigInt(x)) / 10_000n);
  if (won.length) won[0] += room - won.reduce((x, y) => x + y, 0n);
  return { won };
}

function seatSplit(a: { gets: bigint; entry: bigint; placed: boolean; shareBps: number }): { backerGets: bigint; playerGets: bigint } {
  if (!a.placed) return { backerGets: a.gets, playerGets: 0n };
  const won = a.gets > a.entry ? a.gets - a.entry : 0n;
  const playerGets = (won * BigInt(a.shareBps)) / 10_000n;
  return { backerGets: a.gets - playerGets, playerGets };
}

/**
 * What a Railcar Offer means for each side, by the spec's worked example (5 Players, Ana Jumps early at 8 s): last off
 * wins 103 after fees on top of the entry. A place returns the Backer's entry first, then the winnings split by the
 * Offer. Out of the last three (an early Jump, or aboard at Impact) the Backer loses the entry and the Player nothing:
 * no Jump is refunded since rules round 2 (decisions Q40).
 */
export function railcarOfferOutcomes(shareBps: number) {
  const { won } = planPayout({ entry: ENTRY, seated: 5, shares: placeSharesBps(3), refunded: 0n, platformBps: 200, studioBps: 300, leaderboardBps: 100 });
  const exampleWon = won[0];
  const split = seatSplit({ gets: ENTRY + exampleWon, entry: ENTRY, placed: true, shareBps });
  return {
    exampleWon,
    place: { backer: split.backerGets - ENTRY, player: split.playerGets },
    unplaced: { backer: -ENTRY, player: 0n },
  };
}

/** The terms a backed Player reads on their accepted Backing. */
export const backingTerms = (game: BackedGame, sharePct: number): string =>
  game === "railcar"
    ? `Their Gemas fund your entry. Only the last three off are paid: if you Jump earlier or are aboard when the bomb goes off, they lose it and you owe nothing. If you place, their entry returns first, then you keep ${sharePct}% of the winnings.`
    : `Their Gemas fund your entry. If you lose, they bear it and you owe nothing. If you win, their entry returns first, then you keep ${sharePct}% of what remains.`;
