import type { Assignment, OwnBoard, Table } from "./live-chain";
import { atAssignedEpoch } from "../../lib/chain/table-epoch";
import { atNextEpoch } from "../../lib/chain/table-clean";
import { untabledRefundDue } from "../../lib/chain/match-status";
import { MAX_SEED_REQUESTS, SEED_RETRY_SLOTS, SEED_SLOTS, TABLE_PHASE, canFinalizeTable, phaseAt, tableOf } from "./live-chain";

/**
 * How long a table has to stay in the same state before this Player's page does a step anyone may do. The joiner goes at
 * once; the opener waits a little longer, so the two pages do not send the same step together. A lost race is harmless
 * because every step re-reads the table. The keeper (one pass every ~30 s) does these steps only when both pages are gone,
 * so the pages must not wait for it: waiting six seconds for it added ~25 s to every start and ~15 s to every result.
 */
export const STEP_IN_MS = 0;
export const OPENER_EXTRA_MS = 1_200;

/** What the driver does next. `run` means the Player is playing: the submitter owns the moves. */
export type Step =
  | { kind: "wait"; why: "table" | "setup" | "unbegun" | "opponent" | "seed" | "clock" | "result" | "payout" | "elsewhere" }
  | { kind: "refundUntabled" }
  | { kind: "beginMatch" }
  | { kind: "seatPlayers" }
  | { kind: "checkIn" }
  | { kind: "requestSeed" }
  | { kind: "start" }
  | { kind: "begin" }
  | { kind: "run" }
  | { kind: "close" }
  | { kind: "commitTable" }
  | { kind: "finalize" }
  | { kind: "done" };

export interface DriveInput {
  seat: 0 | 1;
  /** tesoro_core's view of the Match. */
  status: "open" | "active" | "settled" | "refunded";
  assignment: Assignment | null;
  /** The table in the rollup, `null` when it cannot be read. */
  table: Table | null;
  /** The table as the base layer last saw it, read only once the result is in; `null` before. */
  baseTable: Table | null;
  /** The rollup slot now, from the page's clock. */
  slot: number;
  /** Unix seconds (compared with the Match's deadline, and with the start deadline once a table moved on without this Match). */
  nowS: number;
  /** The rollup's clock is past the Assignment's start deadline (`ChainClock.passed`: false while that is not known, and the program decides). */
  startClosed: boolean;
  /** tesoro_core's refund deadline of the Match (the join plus an hour until a table is assigned). */
  deadline: number;
  /** The Player's own Board; `null` before they were seated and when it cannot be read. */
  board: OwnBoard | null;
  /** How long the table has been in this state as this page sees it. */
  stalledMs: number;
}

/** Steps nobody should repeat faster than this, ms. */
export const MIN_GAP_MS: Partial<Record<Step["kind"], number>> = { refundUntabled: 8_000, beginMatch: 2_500, seatPlayers: 2_500, requestSeed: 5_000, start: 2_500, close: 2_500, commitTable: 5_000, finalize: 8_000, checkIn: 1_500, begin: 600 };

/** True once this page should do a step anyone may do. */
export const steppedIn = (i: Pick<DriveInput, "seat" | "stalledMs">): boolean => i.stalledMs >= STEP_IN_MS + (i.seat === 0 ? OPENER_EXTRA_MS : 0);

/**
 * The one step this page takes next, from what it has read. Pure: no reads, no sends. Steps anyone may do (`beginMatch`,
 * `seatPlayers`, `requestSeed`, `start`, `close`, `commitTable`, `finalize`) wait for `steppedIn` (the opener a little longer
 * than the joiner); the Player's own steps (`checkIn`, `begin`) go at once.
 */
export function nextStep(i: DriveInput): Step {
  if (i.status === "settled" || i.status === "refunded") return { kind: "done" };
  if (i.status === "open") return { kind: "wait", why: "opponent" };
  const a = i.assignment;
  // No table in TABLE_WAIT_SECS: either page refunds it (both at once is harmless, the second is refused).
  if (!a) return untabledRefundDue(i.deadline, i.nowS) ? { kind: "refundUntabled" } : { kind: "wait", why: "table" };
  const t = i.table;
  if (!t) return { kind: "wait", why: "setup" };
  const late = steppedIn(i);

  // The previous Match settled and the table is not reset yet: begin_match resets it once it may (30 s after the result).
  // After the start window the Match can no longer begin there: it is refunded once the table moves past its epoch.
  if (atNextEpoch(a, t)) return i.startClosed ? { kind: "wait", why: "unbegun" } : late ? { kind: "beginMatch" } : { kind: "wait", why: "setup" };

  // The table moved on to another Match: this Match's result is in the committed ring.
  if (!tableOf(a, t) && !(t.phase === TABLE_PHASE.idle && atAssignedEpoch(a, t))) return i.baseTable && canFinalizeTable(i.baseTable, a, i.nowS) && late ? { kind: "finalize" } : { kind: "wait", why: "payout" };

  const phase = phaseAt(t, i.slot);
  switch (t.phase) {
    case TABLE_PHASE.idle:
      // Never begun: only inside the start window (after it, tesoro_core refunds at its deadline).
      return late && !i.startClosed ? { kind: "beginMatch" } : { kind: "wait", why: "setup" };
    case TABLE_PHASE.closed: {
      if (t.dirty) return late ? { kind: "commitTable" } : { kind: "wait", why: "result" };
      return i.baseTable && canFinalizeTable(i.baseTable, a, i.nowS) && late ? { kind: "finalize" } : { kind: "wait", why: "payout" };
    }
  }

  if (phase === "ended") return late ? { kind: "close" } : { kind: "wait", why: "result" };

  if (t.phase === TABLE_PHASE.assigned) {
    if (!t.seatsOpen) return late ? { kind: "seatPlayers" } : { kind: "wait", why: "setup" };
    if (!t.checkedIn[i.seat]) return { kind: "checkIn" };
    return { kind: "wait", why: "opponent" };
  }

  if (t.phase === TABLE_PHASE.seeding) {
    if (!t.seedReady) {
      const due = !t.reqPending || (i.slot - t.reqSlot >= SEED_RETRY_SLOTS && t.reqCount < MAX_SEED_REQUESTS);
      return late && due && i.slot - t.seedingSlot < SEED_SLOTS ? { kind: "requestSeed" } : { kind: "wait", why: "seed" };
    }
    if (!t.startSlot) return late ? { kind: "start" } : { kind: "wait", why: "seed" };
  }

  // getReady: the run is on the clock from `start_slot`.
  if (phase === "getReady") return { kind: "wait", why: "clock" };
  if (!i.board) return { kind: "wait", why: "setup" };
  if (!i.board.began) return { kind: "begin" };
  return { kind: "run" };
}
