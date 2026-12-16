/**
 * DEV ONLY (NEXT_PUBLIC_DEV_WALLET=1, never in production builds): a populated fake Account so the
 * shell and Lobby can be reviewed and screenshotted with data. Open the app with `?dev=demo`.
 * Nothing here is read from chain.
 */
import { PublicKey } from "@solana/web3.js";
import { DEV_WALLET } from "./config";
import { playedRows, type PlayerAccount } from "./player-account";
import type { AccountSnapshot, ChainMatch } from "./read";
import type { GameId } from "../mock/types";
import type { SettledMatch } from "./recent";
import type { WalletState } from "./core/state";

export function demoMode(): boolean {
  if (!DEV_WALLET || typeof window === "undefined") return false;
  try {
    return sessionStorage.getItem("tesoro-dev-slot") === "demo";
  } catch {
    return false;
  }
}

const key = (seed: number) => PublicKey.findProgramAddressSync([Buffer.from(`demo-${seed}`)], PublicKey.default)[0];
const ago = (mins: number) => Date.now() - mins * 60_000;
/** A demo Match key: the opener is a demo Account, the counter is the opening time. */
const idAt = (ms: number) => `${key(3).toBase58()}-${ms}`;

export function match(
  game: GameId,
  entry: number,
  win: boolean,
  mins: number,
  scores: [number, number],
  me = key(1).toBase58(),
): ChainMatch {
  const openedAt = ago(mins);
  const them = key(2 + mins).toBase58();
  return {
    id: idAt(openedAt),
    opener: key(3).toBase58(),
    n: BigInt(openedAt),
    game,
    address: key(100 + mins),
    status: "settled",
    running: null,
    openedAt,
    // Trading Duel demo Matches trade ETH.
    asset: game === "trading-duel" ? 1 : 0,
    entry,
    seat: 0,
    opponent: them,
    deadline: 0,
    challenge: false,
    sides: [
      { player: me, funder: me, shareBps: 0 },
      { player: them, funder: them, shareBps: 0 },
    ],
    backerSeat: null,
    backing: null,
    fees: { platformBps: 0, studioBps: 0, leaderboardBps: 0 },
    winner: game !== "block-puzzle" ? (win ? "opener" : "joiner") : null,
    session:
      game === "block-puzzle"
        ? { settled: true, result: win ? "opener" : "joiner", scores: win ? scores : [scores[1], scores[0]], seed: 0n }
        : null,
  };
}

/** The same Match played under a Backing (or, with `asBacker`, funded by this Account for another Player). */
export function backed(m: ChainMatch, other: string, shareBps = 4000, asBacker = false): ChainMatch {
  const me = m.sides[0].player;
  const player = asBacker ? other : me;
  const funder = asBacker ? me : other;
  return {
    ...m,
    seat: asBacker ? null : 0,
    backerSeat: asBacker ? 0 : null,
    sides: [{ player, funder, shareBps }, m.sides[1]],
    backing: { seat: 0, player, funder, shareBps },
  };
}

const DEMO_END = 1_800_000_000;

/** The paid-entry wallet of the demo Player: 20 Gemas, 12.50 USDO, 40 USDC, 500 TXP in Tournament 7. `over` changes any part. */
export function demoWallet(over: Partial<WalletState> = {}): WalletState {
  return {
    config: {
      usdcMint: key(601),
      usdoMint: key(602),
      reserve: key(603),
      feeAccount: key(604),
      purchaseFeeBps: 1_500,
      cashoutFeeBps: 500,
      tournamentSecs: 604_800,
      sealGraceSecs: 3_600,
      latestTournament: 7n,
    },
    tournament: { n: 7n, start: DEMO_END - 604_800, end: DEMO_END, sealGraceSecs: 3_600, pool: 1_234_500_000n },
    account: { gemas: 20_000_000n, nextMatch: 4n, openMatches: 0 },
    txp: 500n,
    usdo: 12_500_000n,
    usdc: 40_000_000n,
    away: { breakUntil: 0, selfExclusionUntil: 0 },
    ...over,
  };
}

export function demoSnapshot(address: string): AccountSnapshot {
  return {
    exists: true,
    accountKey: key(1),
    lamports: 2_000_000_000,
    wallet: demoWallet(),
    funded: [],
    matches: [
      match("block-puzzle", 10, true, 2, [171, 55], address),
      match("holdem", 10, true, 12, [2, 0]),
      match("block-puzzle", 10, false, 240, [102, 133]),
      match("holdem", 10, false, 1440, [1, 2]),
      match("vanguard", 5, true, 3000, [0, 0]),
      // Older history, enough for a second page of All Matches.
      ...Array.from({ length: 18 }, (_, i) =>
        match(i % 3 === 0 ? "holdem" : "block-puzzle", [1, 5, 10][i % 3], i % 4 !== 1, 1500 + i * 97, [120 + ((i * 7) % 40), 80 + ((i * 11) % 50)]),
      ),
    ],
    matchesLoaded: true,
    fetchedAt: Date.now(),
  };
}

export function demoSettled(): SettledMatch[] {
  return [
    // Public wins earn TXP; the Hold'em one is a private Challenge, which pays both entries.
    { id: idAt(ago(2)), game: "block-puzzle", entry: 10, winner: key(701).toBase58(), payout: 0, txp: 1000, scores: [171, 55], at: ago(2) },
    { id: idAt(ago(9)), game: "holdem", entry: 10, winner: key(702).toBase58(), payout: 20, txp: 0, scores: null, at: ago(9) },
    { id: idAt(ago(21)), game: "block-puzzle", entry: 5, winner: key(703).toBase58(), payout: 0, txp: 500, scores: [133, 102], at: ago(21) },
    { id: idAt(ago(33)), game: "vanguard", entry: 5, winner: key(704).toBase58(), payout: 0, txp: 500, scores: null, at: ago(33) },
  ];
}

/** Addresses for the Account page's other states: an Account that has not played, and an address with no Account. */
export const DEMO_NEW_ACCOUNT = key(998).toBase58();
export const DEMO_NO_ACCOUNT = key(999).toBase58();

/** Any Player's Account as others see it. The signed-in demo Account shows its own Matches; every other key gets the same varied history. */
export function demoPlayerAccount(address: string): PlayerAccount {
  if (address === DEMO_NO_ACCOUNT) return { exists: false, played: [], rows: [] };
  if (address === DEMO_NEW_ACCOUNT) return { exists: true, played: [], rows: [] };
  if (address === key(1).toBase58()) {
    const played = demoSnapshot(address).matches;
    return { exists: true, played, rows: playedRows(played) };
  }
  const m = (game: GameId, entry: number, win: boolean, mins: number, scores: [number, number] = [0, 0]) =>
    match(game, entry, win, mins, scores, address);

  const draw = m("block-puzzle", 10, true, 600, [118, 118]);
  const played: ChainMatch[] = [
    m("block-puzzle", 10, true, 4, [171, 55]),
    m("holdem", 10, false, 90),
    m("block-puzzle", 5, true, 420, [133, 102]),
    { ...draw, status: "refunded", session: draw.session && { ...draw.session, result: "draw" } },
    { ...m("holdem", 10, false, 720), status: "refunded", winner: null },
    ...Array.from({ length: 24 }, (_, i) =>
      m(i % 3 === 0 ? "holdem" : "block-puzzle", [1, 5, 10][i % 3], i % 5 !== 2, 1500 + i * 97, [120 + ((i * 7) % 40), 80 + ((i * 11) % 50)]),
    ),
  ];
  return { exists: true, played, rows: playedRows(played) };
}
