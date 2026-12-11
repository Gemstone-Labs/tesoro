import { rideLine } from "../../games/railcar/words";
import { fmtGemas } from "../format";
import { GAME_NAMES } from "../mock";
import type { GameId, MatchResult } from "../mock/types";
import { winTxp } from "../tournament/win";
import { backerDelta, matchDelta, seatResult } from "./ledger";
import type { ChainMatch } from "./read";
import type { RideRole } from "./ride-record";

/** A Game a history row can name: the head-to-head Games, and Railcar (a ride of 5 to 100 Players). */
export type HistoryGame = GameId | "railcar";

export const historyGameName = (g: HistoryGame): string => (g === "railcar" ? "Railcar" : GAME_NAMES[g]);

/** Where a finished Match opens: a ride on Railcar's own ride page, any other Match on the Match page. */
export const matchHref = (r: { id: string; game: HistoryGame }): string => (r.game === "railcar" ? `/play/railcar/ride/${r.id}` : `/play/match/${r.id}`);

/**
 * One finished Match in an Account's history, as a Player or as the Backer who funded it. `funder`: a Railcar car core
 * refunded before its ride was revealed, where the history knows only that this Account paid one seat's entry, not
 * whether it rode or backed that seat; such a row claims no seat, Jump or Player.
 */
export interface HistoryRow {
  id: string;
  game: HistoryGame;
  entry: number;
  role: "player" | "backer" | "funder";
  /** From the result, never from `delta`: a backed Player's loss moves 0 Gemas and is still a loss. */
  result: MatchResult;
  /** Gemas this Account gained (+) or lost (−) at settlement: −entry for both sides of a public Match, ±entry in a private one. */
  delta: number;
  /** TXP this Account's win earned (100 per Gema entered in a public Match); 0 or absent otherwise. */
  txp?: number;
  /** The other party of a Backing: the Backer when this Account played backed, the Player when it backed. */
  backing: { other: string; shareBps: number } | null;
  /** Block Burst only: [this side's score, the opponent's]. */
  scores: [number, number] | null;
  /** TesoroAccount key of whoever played against this side, when anyone did. */
  opp: string | null;
  /** Milliseconds since the epoch the Match opened. */
  at: number;
  /** Trading Duel only: the asset index the Match traded (0 SOL, 1 ETH, 2 HYPE). */
  asset: number | null;
  /** What the Backer of this Player's side gained (+) or lost (−); present on rows read from the Match history, null for an unbacked Match. */
  backerDelta?: number | null;
  /** A Railcar ride: this seat's part in it. */
  ride?: RideRole;
}

/** The history row of a finished Match, or null while it is unfinished or its result is not read yet. */
export function historyRow(m: ChainMatch): HistoryRow | null {
  if (m.status !== "settled" && m.status !== "refunded") return null;
  const role = m.seat !== null ? "player" : m.backing && m.backerSeat !== null ? "backer" : null;
  if (!role) return null;
  const seat = m.seat ?? (m.backing as NonNullable<ChainMatch["backing"]>).seat;
  const draw = !!m.session?.settled && m.session.result === "draw";
  const result = draw ? "draw" : m.status === "refunded" ? "refunded" : seatResult(m, seat);
  // A settled Match whose Session or Hold'em table could not be read has no known result: never a refund.
  if (!result) return null;
  const delta =
    result === "draw" || result === "refunded"
      ? 0
      : role === "player"
        ? matchDelta(m)
        : backerDelta({ ...m, backerSeat: seat, shareBps: m.backing?.shareBps ?? 0 });
  const backing = m.backing ? { other: role === "player" ? m.backing.funder : m.backing.player, shareBps: m.backing.shareBps } : null;
  const txp = role === "player" && result === "won" && !m.challenge ? (m.settled?.txp ?? winTxp(m.entry)) : 0;
  const s = m.session;
  return {
    id: m.id,
    game: m.game,
    entry: m.entry,
    role,
    result,
    delta,
    txp,
    backing,
    scores: s && s.settled ? (seat === 0 ? s.scores : [s.scores[1], s.scores[0]]) : null,
    opp: m.sides[1 - seat]?.player ?? null,
    at: m.openedAt,
    asset: m.game === "trading-duel" ? m.asset : null,
  };
}

/** Every finished Match of an Account (played and funded), newest first. */
export function accountHistory(played: ChainMatch[], funded: ChainMatch[] = []): HistoryRow[] {
  return [...played, ...funded]
    .map(historyRow)
    .filter((r): r is HistoryRow => r !== null)
    .sort((a, b) => b.at - a.at);
}

/** Every result a finished Match can have, in the order the filter shows them. */
export const RESULTS: readonly MatchResult[] = ["won", "lost", "draw", "no-show", "refunded"];
/** What a Match history shows by default: Matches that were played, and no-shows (each side paid the Platform Fee). Refunds stay hidden until asked for. */
export const PLAYED: readonly MatchResult[] = ["won", "lost", "draw", "no-show"];

/** True for a Match that was never played (a refund or a no-show): left out of records, rematches and play counts. */
export const unplayed = (r: MatchResult): boolean => r === "refunded" || r === "no-show";

/** The results a `?result=` value shows: the played ones when it is absent or unreadable, none for "none". */
export function resultFilter(v: string | null): MatchResult[] {
  if (v === null) return [...PLAYED];
  if (v === "none") return [];
  const asked = v.split(",");
  const shown = RESULTS.filter((r) => asked.includes(r));
  return shown.length > 0 ? shown : [...PLAYED];
}

/** The `?result=` value for a set of results: null for the default, "none" for none. */
export function resultParam(results: readonly MatchResult[]): string | null {
  const shown = RESULTS.filter((r) => results.includes(r));
  if (shown.join() === PLAYED.join()) return null;
  return shown.length > 0 ? shown.join(",") : "none";
}

/** The set with one result switched on or off. */
export function toggleResult(results: readonly MatchResult[], r: MatchResult): MatchResult[] {
  return RESULTS.filter((x) => (x === r ? !results.includes(x) : results.includes(x)));
}

export const HISTORY_PAGE = 10;

/** One page of rows (1-based, clamped to the pages that exist). */
export function historyPage<T>(rows: T[], page: number, size = HISTORY_PAGE): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { rows: rows.slice((p - 1) * size, p * size), page: p, pages };
}

/** An Account key as shown everywhere: first four, last four. */
export const shortKey = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;

/** The Gema change of a row as shown: a backed Player's loss is "0 Gemas", never their entry. */
export function amountText(r: HistoryRow): string {
  if (r.result === "draw") return "Entry returned";
  if (r.result === "refunded") return "Entry refunded";
  if (r.result === "no-show") return r.delta === 0 ? "No-show" : `No-show, Platform Fee ${fmtGemas(Math.abs(r.delta))} Gemas`;
  if (r.result === "won" && r.txp) return `+${r.txp.toLocaleString("en-US")} TXP`;
  const sign = r.delta > 0 ? "+" : r.delta < 0 ? "−" : "";
  return `${sign}${fmtGemas(Math.abs(r.delta))} Gemas`;
}

/**
 * The line under a banner's result: the entry, how a ride went, then who else was in the Backing (`backing`, by default
 * `backingText`). A `funder` row says only what holds for a rider and a Backer alike.
 */
export function bannerLine(r: HistoryRow, backing: string | null = backingText(r)): string {
  if (r.role === "funder") return `Car refunded · ${fmtGemas(r.entry)} back to you`;
  const ride = r.ride ? rideLine(r.ride) : null;
  return [`Entry ${fmtGemas(r.entry)}`, ride, backing].filter(Boolean).join(" · ");
}

/** Who else was in the Backing, worded as the Result screen's split does. Null for an unbacked Match. */
export function backingText(r: HistoryRow): string | null {
  if (!r.backing) return null;
  const other = shortKey(r.backing.other);
  if (r.role === "backer") return `You backed ${other}`;
  return r.result === "lost" ? `Backer ${other} bore the loss` : `Backed by ${other}`;
}
