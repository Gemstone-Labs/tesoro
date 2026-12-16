import { fmtGemas } from "../format";
import type { GameId } from "../mock/types";
import type { HistoryGame } from "./history";

/** A settled Match anyone may see: the Lobby ticker. Winners are shown by short key (no names on chain). */
export interface SettledMatch {
  /** The Match key, `<opener>-<n>`. */
  id: string;
  /** Railcar rides arrive here too: the history lists every Game's wins. */
  game: HistoryGame;
  entry: number;
  /** TesoroAccount key of the winning Player. */
  winner: string;
  /** Gemas the winning side received: both entries in a private Match, 0 in a public one. */
  payout: number;
  /** TXP the win earned: 100 per Gema entered in a public Match, 0 in a private one. */
  txp: number;
  /** Block Burst only: [winner score, loser score]. */
  scores: [number, number] | null;
  /** Milliseconds since the epoch the Match opened. */
  at: number;
}

/** What the winner took, for the ticker: "500 TXP" from a public Match, "10 Gemas" (both entries) from a private one. */
export function wonLine(m: Pick<SettledMatch, "payout" | "txp">): string {
  return m.txp > 0 ? `${m.txp.toLocaleString("en-US")} TXP` : `${fmtGemas(m.payout)} Gemas`;
}

export interface SettledQuery {
  game?: GameId;
  /** Only Matches opened at or after this time (ms since the epoch). */
  since?: number;
  limit: number;
}

/**
 * A score pair from the wire. The history stores a Match without scores as JSON null, and the SQL that flips the pair for the
 * winner turns that into [null, null]; anything that is not two numbers is "no scores".
 */
export function readScores(raw: unknown): [number, number] | null {
  return Array.isArray(raw) && raw.length === 2 && raw.every((n) => typeof n === "number" && Number.isFinite(n)) ? [raw[0], raw[1]] : null;
}

/** "171–55", or "" when there are no scores: the one place a score pair becomes text. */
export function scoreLine(scores: unknown): string {
  const pair = readScores(scores);
  return pair ? `${pair[0]}–${pair[1]}` : "";
}

/** Best winning score per Player, highest first. */
export function topScores(settled: SettledMatch[], n = 3): [string, number][] {
  const best = new Map<string, number>();
  for (const m of settled) if (m.scores) best.set(m.winner, Math.max(best.get(m.winner) ?? 0, m.scores[0]));
  return [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}
