import type { Table } from "./chain";
import type { HoldemView } from "./useHoldemMatch";

/** Names one turn: it changes with every move, timeout, closed street and hand. */
export const turnKey = (t: Table) => [t.handNo, t.phase, t.toAct, t.deadline, t.revealOwed, t.closedSlot].join("|");

/** Whether `seat`'s move ended the turn `before` shows. The clock running out ends it too, and counts as a missed turn. */
export const moveCounted = (before: Table | null, after: Table, seat: 0 | 1) => !!before && turnKey(after) !== turnKey(before) && after.missed[seat] <= before.missed[seat];

/** What the page knows of the Player's last move: it was confirmed, or refused, and the table has not been read since; or nobody can say. */
export type LastMove = "confirmed" | "refused" | "unsure";
const SAYS: Record<LastMove, string> = {
  confirmed: "Your move went through. Reading the table again…",
  refused: "Reading the table again…",
  unsure: "We’re not sure your move went through. Check the table before you act again.",
};
/** The line on the table: about the last move for as long as the turn it was made on is on screen, else what went wrong. */
export const tableError = (v: Pick<HoldemView, "lastMove" | "table" | "error">) => (v.lastMove && v.table && turnKey(v.table) === v.lastMove.turn ? SAYS[v.lastMove.is] : v.error);
