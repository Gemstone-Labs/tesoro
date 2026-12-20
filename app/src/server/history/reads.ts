import { HISTORY_PAGE, type HistoryRow } from "@/lib/chain/history";
import type { StoredRide } from "@/lib/chain/ride-record";
import { HIDDEN_GAMES, HISTORY_GAMES } from "@/lib/games";
import type { Win } from "@/lib/review/flags";
import { matchKeyOf, type MatchKey } from "./match-key";
import type { Rpc } from "./rpc";

/** Banners per page: the same as the pages the app cuts from the full history. */
export const HISTORY_PAGE_SIZE = HISTORY_PAGE;

/**
 * One page of an Account's finished Matches, played and funded, newest first (page 1-based, clamped), optionally of one Game id.
 * `hidden` Games are left out of the rows, the total and the page count.
 */
export async function accountHistory(rpc: Rpc, account: string, page = 1, size = HISTORY_PAGE_SIZE, game: string | null = null, hidden: readonly string[] | null = null) {
  return (await rpc("history_page", { p_account: account, p_page: page, p_size: size, p_game: game, p_hidden: hidden })) as { rows: HistoryRow[]; page: number; pages: number; total: number };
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

/** `accountHistory` with the Games this environment hides left out of the rows, the total and the page count. */
export async function visibleAccountHistory(rpc: Rpc, account: string, page: number, size: number, game: string | null, hidden: ReadonlySet<string> = HIDDEN_GAMES) {
  return accountHistory(rpc, account, page, size, game, hidden.size ? [...hidden] : null);
}

/** `recentWins` of the Games shown here only (the history is shared with environments that show more). */
export async function visibleRecentWins(rpc: Rpc, q: { game?: string; since?: number; limit: number }, games: readonly string[] = HISTORY_GAMES): Promise<RecentWin[]> {
  return recentWins(rpc, { ...q, games });
}

/** The newest settled Matches with a winner, optionally of one game, of only `games`, and created at or after `since` (ms). */
export async function recentWins(rpc: Rpc, q: { game?: string; since?: number; limit: number; games?: readonly string[] }): Promise<RecentWin[]> {
  return (await rpc("recent_wins", { p_game: q.game ?? null, p_since: q.since ?? null, p_limit: q.limit, p_games: q.games ?? null })) as RecentWin[];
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

/** The history RPC still calls Tournament numbers season and TXP points. */
export async function tournamentWins(rpc: Rpc, tournament: number): Promise<Win[]> {
  return (await rpc("season_wins", { p_season: tournament })) as Win[];
}

export { matchKeyOf };
