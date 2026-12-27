import type { Table } from "./chain";
import type { HoldemView } from "./useHoldemMatch";

/** Names one turn: it changes with every move, timeout, closed street and hand. */
export const turnKey = (t: Table) => [t.handNo, t.phase, t.toAct, t.deadline, t.revealOwed, t.closedSlot].join("|");

/** Whether `seat`'s move ended the turn `before` shows. The clock running out ends it too, and counts as a missed turn. */
export const moveCounted = (before: Table | null, after: Table, seat: 0 | 1) => !!before && turnKey(after) !== turnKey(before) && after.missed[seat] <= before.missed[seat];

const NOT_SURE = "We’re not sure your move went through. Check the table before you act again.";
/** What the table says went wrong. An unsure move is said for as long as the turn it was made on is on screen. */
export const tableError = (v: Pick<HoldemView, "unsure" | "table" | "error">) => (v.unsure !== null && v.table && turnKey(v.table) === v.unsure ? NOT_SURE : v.error);
