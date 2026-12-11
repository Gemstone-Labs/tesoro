/**
 * DEV ONLY (NEXT_PUBLIC_DEV_WALLET=1, never in production builds): a populated fake Account so the
 * shell and Lobby can be reviewed and screenshotted with data. Open the app with `?dev=demo`.
 * Nothing here is read from chain.
 */
import { PublicKey } from "@solana/web3.js";
import { DEV_WALLET } from "./config";
import type { BackingBoard, ChainRequest } from "./backing";
import { playedRows, type PlayerAccount } from "./player-account";
import type { AccountSnapshot, ChainHolding, ChainMatch, ChainPosition } from "./read";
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
    fees: { platformBps: 500, studioBps: 0, leaderboardBps: 0 },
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

/** One basket line for fixtures and stories: line `n` of a Source, planned to repay 30 days out. */
export function fixtureHolding(n: number, over: Partial<ChainHolding> = {}): ChainHolding {
  const isOwn = over.isOwn ?? true;
  const amount = over.amount ?? 100n;
  const dueAt = over.dueAt ?? Math.floor(Date.now() / 1000) + 30 * 86_400;
  const source = over.source ?? key(300 + n);
  return {
    key: `${isOwn ? 0 : 1}:${dueAt}:${source.toBase58()}:3:0`,
    line: { side: isOwn ? 0 : 1, dueAt: BigInt(dueAt), class: 3, tranche: 0 },
    store: "basket",
    source,
    position: key(400 + n),
    stakeMint: null,
    isOwn,
    classId: 3,
    tranche: 0,
    dueAt,
    amount,
    reserved: 0n,
    free: amount,
    redeemable: 0n,
    pending: amount - (over.redeemable ?? 0n),
    yieldFeeBps: 2_000,
    poolBps: 5_000,
    sourceDebt: 0n,
    unitNum: 10n ** 13n,
    unitDen: 110_000_000n,
    sourceOwner: key(500 + n).toBase58(),
    asset: "SOL",
    native: false,
    eth: null,
    sourceIndex: 0,
    open: false,
    accounts: [],
    ...over,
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
    ...over,
  };
}

export function demoSnapshot(address: string): AccountSnapshot {
  const holding = (n: number, isOwn: boolean, amount: bigint, redeemable: bigint, asset: "SOL" | "HYPE"): ChainHolding =>
    fixtureHolding(n, {
      isOwn,
      amount,
      redeemable,
      asset,
      sourceOwner: isOwn ? address : key(500 + n).toBase58(),
      // SOL at $110, HYPE at $40; both held by core in 9-decimal units
      unitNum: 10n ** 13n,
      unitDen: asset === "SOL" ? 110_000_000n : 40_000_000n,
    });
  const position: ChainPosition = {
    address: key(400 + 1),
    asset: "SOL",
    principal: 40,
    apy: 0.07,
    status: "locked",
    advances: 1,
    advance: { source: key(300 + 1), gemasIssued: 10500, horizonMonths: 3, debtGemas: 5500 },
    debt: 0.55,
    yieldAccrued: 0.15,
    native: null,
    eth: null,
  };
  return {
    exists: true,
    accountKey: key(1),
    lamports: 2_000_000_000,
    wallet: demoWallet(),
    ownTotal: 3500n,
    wonTotal: 1500n,
    reservedTotal: 0n,
    ticketNeed: 0n,
    feeTotal: 0n,
    stores: null,
    holdings: [holding(1, true, 3500n, 1240n, "SOL"), holding(2, false, 1500n, 0n, "HYPE")],
    positions: [position],
    matches: [
      match("block-puzzle", 1000, true, 2, [171, 55]),
      backed(match("block-puzzle", 1000, false, 7, [96, 140]), key(801).toBase58()),
      match("holdem", 1000, true, 12, [2, 0]),
      match("block-puzzle", 1000, false, 240, [102, 133]),
      match("holdem", 1000, false, 1440, [1, 2]),
      match("vanguard", 500, true, 3000, [0, 0]),
      // Older history, enough for a second page of All Matches.
      ...Array.from({ length: 18 }, (_, i) =>
        match(i % 3 === 0 ? "holdem" : "block-puzzle", [100, 500, 1000][i % 3], i % 4 !== 1, 1500 + i * 97, [120 + ((i * 7) % 40), 80 + ((i * 11) % 50)]),
      ),
    ],
    market: null,
    funded: [backed(match("block-puzzle", 1000, true, 30, [150, 88]), key(802).toBase58(), 4000, true)],
    matchesLoaded: true,
    fetchedAt: Date.now(),
  };
}

/** A seeded Gema change per Match for a demo record: a win nets the entry less 12% (Fees on a Pot of two entries), a loss costs the entry. `behind` loses the big entries. */
function demoPnl(seed: number, matches: number, wins: number, behind = false): number[] {
  let x = seed * 9301 + 49297;
  const rnd = () => (x = (x * 9301 + 49297) % 233280) / 233280;
  const entries = [100, 500, 1000];
  const results = Array.from({ length: matches }, (_, i) => i < wins).sort(() => rnd() - 0.5);
  return results.map((won) => {
    const entry = behind ? (won ? 500 : entries[1 + Math.floor(rnd() * 2)]) : entries[Math.floor(rnd() * 3)];
    return won ? Math.round(entry * 0.88) : -entry;
  });
}

export function demoBoard(): BackingBoard {
  const req = (n: number, game: GameId, entry: number, matches: number, wins: number, mins = 60, behind = false): ChainRequest => ({
    address: key(600 + n),
    nonce: BigInt(n),
    player: key(700 + n).toBase58(),
    game,
    entry,
    expiresAt: Math.floor(Date.now() / 1000) + mins * 60,
    status: "open",
    live: true,
    record: { matches, wins },
    pnl: demoPnl(n, matches, wins, behind),
  });
  return {
    requests: [
      req(1, "block-puzzle", 1000, 38, 23, 58),
      req(2, "holdem", 500, 24, 14, 1290),
      req(3, "block-puzzle", 1000, 52, 34, 312),
      req(4, "holdem", 1000, 17, 9, 14, true),
      req(5, "trading-duel", 500, 31, 21, 845),
      req(6, "block-puzzle", 500, 0, 0, 1380),
      req(7, "holdem", 1000, 64, 37, 96),
      req(8, "vanguard", 500, 12, 7, 410),
    ],
    offers: [],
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
  if (address === DEMO_NO_ACCOUNT) return { exists: false, played: [], rows: [], requests: [] };
  if (address === DEMO_NEW_ACCOUNT) return { exists: true, played: [], rows: [], requests: [] };
  if (address === key(1).toBase58()) {
    const played = demoSnapshot(address).matches;
    return { exists: true, played, rows: playedRows(played), requests: [] };
  }
  const m = (game: GameId, entry: number, win: boolean, mins: number, scores: [number, number] = [0, 0]) =>
    match(game, entry, win, mins, scores, address);
  const [backerA, backerB] = [key(801).toBase58(), key(802).toBase58()];
  const draw = m("block-puzzle", 1000, true, 600, [118, 118]);
  const played: ChainMatch[] = [
    m("block-puzzle", 1000, true, 4, [171, 55]),
    backed(m("block-puzzle", 1000, true, 35, [150, 88]), backerA),
    m("holdem", 1000, false, 90),
    backed(m("holdem", 1000, false, 180), backerA),
    backed(m("block-puzzle", 1000, true, 300, [164, 97]), backerB, 3000),
    m("block-puzzle", 500, true, 420, [133, 102]),
    { ...draw, status: "refunded", session: draw.session && { ...draw.session, result: "draw" } },
    { ...m("holdem", 1000, false, 720), status: "refunded", winner: null },
    backed(m("block-puzzle", 1000, false, 900, [96, 140]), backerB, 3000),
    ...Array.from({ length: 24 }, (_, i) =>
      m(i % 3 === 0 ? "holdem" : "block-puzzle", [100, 500, 1000][i % 3], i % 5 !== 2, 1500 + i * 97, [120 + ((i * 7) % 40), 80 + ((i * 11) % 50)]),
    ),
  ];
  return { exists: true, played, rows: playedRows(played), requests: demoBoard().requests.filter((r) => r.player === address) };
}
