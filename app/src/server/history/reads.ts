import { HISTORY_PAGE, type HistoryRow } from "@/lib/chain/history";
import type { StoredRide } from "@/lib/chain/ride-record";
import { HIDDEN_GAMES, historyGameShown } from "@/lib/games";
import type { Win } from "@/lib/review/flags";
import { matchKeyOf, type MatchKey } from "./match-key";
import type { Rpc } from "./rpc";

/** Banners per page: the same as the pages the app cuts from the full history. */
export const HISTORY_PAGE_SIZE = HISTORY_PAGE;

/** One page of an Account's finished Matches, played and funded, newest first (page 1-based, clamped), optionally of one Game id. */
export async function accountHistory(rpc: Rpc, account: string, page = 1, size = HISTORY_PAGE_SIZE, game: string | null = null) {
  return (await rpc("history_page", { p_account: account, p_page: page, p_size: size, p_game: game })) as { rows: HistoryRow[]; page: number; pages: number; total: number };
}

export interface MatchPage {
  id: string;
  game: string;
  entry: number;
  status: "seen" | "settling" | "refunding" | "settled" | "refunded";
  kind: number | null;
  challenge: boolean;
  asset: number;
  openedAt: number;
  settledAt: number | null;
  sides: [{ player: string; funder: string }, { player: string; funder: string } | null];
  winnerSide: 0 | 1 | null;
  winner: string | null;
  loser: string | null;
  points: number | null;
  season: number | null;
  fees: { platform: number; studio: number; leaderboard: number };
  chunks: number;
  scores: [number, number] | null;
  /** `side` is the core seat on a ride. */
  parties: { account: string; role: "player" | "backer" | "funder"; side: number; result: string; delta: number; backingOther: string | null; shareBps: number | null }[];
  /** A Railcar ride: everything it revealed, to replay it. */
  ride?: StoredRide;
}

/** The Match page of a Match whose run has started, or null while it is unknown to the history. */
export async function matchPage(rpc: Rpc, id: MatchKey): Promise<MatchPage | null> {
  return (await rpc("match_record", { p_opener: id.opener, p_n: id.n.toString() })) as MatchPage | null;
}

export interface WinCard {
  id: string;
  game: string;
  entry: number;
  /** TesoroAccount of the winning Player. */
  winner: string;
  /** Gemas the winner gained: the loser's entry in a private Match, 0 in a public one. */
  gemas: number;
  /** TXP the win earned: 100 per Gema entered in a public Match, 0 in a private one. */
  txp: number;
  /** A Railcar ride's card: the winner is its last Player off. */
  ride?: StoredRide;
}

/** The card of a settled Match with a winner, or null for any other Match. */
export async function winCard(rpc: Rpc, id: MatchKey): Promise<WinCard | null> {
  return (await rpc("win_card", { p_opener: id.opener, p_n: id.n.toString() })) as WinCard | null;
}

export interface RecentWin {
  id: string;
  game: string;
  entry: number;
  winner: string;
  /** Gemas the winning side received: both entries in a private Match, 0 in a public one. */
  payout: number;
  /** TXP the win earned: 100 per Gema entered in a public Match, 0 in a private one. */
  txp: number;
  /** Block Burst only: [winner score, loser score]. */
  scores: [number, number] | null;
  at: number;
}

const VISIBLE_PAGE = 200;
const VISIBLE_MAX_PAGES = 10;

/**
 * `accountHistory` with the Games this environment hides taken out of the rows, the total and the page count.
 * A request for one visible Game passes straight through; otherwise it reads up to 2,000 of the newest rows and cuts the page itself.
 */
export async function visibleAccountHistory(rpc: Rpc, account: string, page: number, size: number, game: string | null, hidden: ReadonlySet<string> = HIDDEN_GAMES) {
  if (hidden.size === 0 || game) return accountHistory(rpc, account, page, size, game);
  const first = await accountHistory(rpc, account, 1, VISIBLE_PAGE, null);
  const rest = await Promise.all(Array.from({ length: Math.max(0, Math.min(first.pages, VISIBLE_MAX_PAGES) - 1) }, (_, i) => accountHistory(rpc, account, i + 2, VISIBLE_PAGE, null)));
  const rows = [first, ...rest].flatMap((r) => r.rows).filter((r) => !hidden.has(r.game));
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(Math.max(1, page), pages);
  return { rows: rows.slice((at - 1) * size, at * size), page: at, pages, total: rows.length };
}

/** `recentWins` of the Games shown here only (the history is shared with environments that show more). */
export async function visibleRecentWins(rpc: Rpc, q: { game?: string; since?: number; limit: number }, shown: (game: string) => boolean = historyGameShown): Promise<RecentWin[]> {
  return (await recentWins(rpc, { ...q, limit: 200 })).filter((w) => shown(w.game)).slice(0, q.limit);
}

/** The newest settled Matches with a winner, optionally of one game and created at or after `since` (ms). */
export async function recentWins(rpc: Rpc, q: { game?: string; since?: number; limit: number }): Promise<RecentWin[]> {
  return (await rpc("recent_wins", { p_game: q.game ?? null, p_since: q.since ?? null, p_limit: q.limit })) as RecentWin[];
}

export interface PlayerForm {
  matches: number;
  wins: number;
  /** The Player's Gema change in each Match with a winner, oldest first. */
  pnl: number[];
}

/** Each Player's real record for the Backing board; a Player with no finished Match is absent. */
export async function playerForms(rpc: Rpc, players: string[]): Promise<Map<string, PlayerForm>> {
  if (!players.length) return new Map();
  const forms = (await rpc("player_forms", { p_accounts: players })) as Record<string, PlayerForm>;
  return new Map(Object.entries(forms));
}

export type PassportResult = "won" | "lost" | "draw" | "refunded";

export interface GameRecord {
  game: string;
  played: number;
  won: number;
  lost: number;
  draw: number;
  refunded: number;
}

export interface Passport {
  account: string;
  played: number;
  won: number;
  lost: number;
  draw: number;
  refunded: number;
  games: GameRecord[];
  /** The Match that earned the first-win achievement; null until the Player has won one. `opp` is null on a Railcar ride. */
  firstWin: { id: string; game: string; entry: number; opp: string | null; at: number } | null;
  recent: { id: string; game: string; entry: number; result: PassportResult; opp: string | null; at: number }[];
}

const PASSPORT_GAMES = ["block-puzzle", "holdem", "trading-duel", "vanguard", "railcar"];

/**
 * A Player's public record, derived from the settled history: results only, never scores, hands, boards or moves.
 * Games this environment hides are left out of every count.
 */
export async function playerPassport(rpc: Rpc, account: string, shown: (game: string) => boolean = historyGameShown): Promise<Passport> {
  return (await rpc("player_passport", { p_account: account, p_games: PASSPORT_GAMES.filter(shown) })) as Passport;
}

/** The history RPC still calls Tournament numbers season and TXP points. */
export async function tournamentWins(rpc: Rpc, tournament: number): Promise<Win[]> {
  return (await rpc("season_wins", { p_season: tournament })) as Win[];
}

export { matchKeyOf };
