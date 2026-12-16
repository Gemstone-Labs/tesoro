/**
 * What a closed Match did to one Player, from tesoro_core's record of how it ended (`RunKind`) and its terms. The spec's
 * result table: a public win burns both entries and the winner earns 100 TXP per Gema of entry; a private win moves both
 * entries to the winner; a draw and every outcome with no winner give both entries back.
 */
import { TXP_PER_GEMA_ENTERED } from "@/lib/tournament/rules";

export interface MatchResultOf {
  status: "settled" | "refunded";
  winner: "opener" | "joiner" | "draw" | null;
  /** The Player's change in Gemas (whole Gemas); 0 for an onlooker. */
  delta: number;
  /** TXP the Player earned. */
  txp: number;
}

/** `kind`: the `RunKind` as decoded (`{ Win: { winner } }`, or Anchor's camelCase `{ win: { winner } }`). `entry` in whole Gemas. */
export function matchResult(m: { kind: object; private: boolean; entry: number; seat: 0 | 1 | null }): MatchResultOf {
  const name = (Object.keys(m.kind)[0] ?? "").toLowerCase();
  const won = (m.kind as Record<string, { winner?: number }>)[Object.keys(m.kind)[0]]?.winner;
  if (name === "draw") return { status: "settled", winner: "draw", delta: 0, txp: 0 };
  if (name !== "win" || (won !== 0 && won !== 1)) return { status: "refunded", winner: null, delta: 0, txp: 0 };
  const winner = won === 0 ? "opener" : "joiner";
  if (m.seat === null) return { status: "settled", winner, delta: 0, txp: 0 };
  const mine = m.seat === won;
  if (m.private) return { status: "settled", winner, delta: mine ? m.entry : -m.entry, txp: 0 };
  return { status: "settled", winner, delta: -m.entry, txp: mine ? m.entry * Number(TXP_PER_GEMA_ENTERED) : 0 };
}
