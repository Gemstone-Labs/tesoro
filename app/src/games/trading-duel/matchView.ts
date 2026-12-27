import { COLUMNS, NO_PICK } from "./grid";
import { DRAW, STATUS, type Book, type Duel } from "./chain";

/** Rows you picked and the chain has not confirmed yet, by column (`NO_PICK` is a pending clear). */
export type PendingPicks = Readonly<Record<number, number>>;

const blank = (): number[] => Array.from({ length: COLUMNS }, () => NO_PICK);

/**
 * Your picks for the screen: your own Book (private, readable only by you) or, without it, what the
 * Duel revealed of you, with the picks still in flight laid over it.
 */
export function mergePicks(book: Book | null, revealed: number[] | null, pending: PendingPicks): number[] {
  const out = [...(book?.picks ?? revealed ?? blank())];
  for (const [c, row] of Object.entries(pending)) out[Number(c)] = row;
  return out;
}

export function dropPending(pending: PendingPicks, column: number): PendingPicks {
  const out: Record<number, number> = { ...pending };
  delete out[column];
  return out;
}

/** Your pending picks without the ones the Book now shows. */
export function settlePending(pending: PendingPicks, book: Book | null): PendingPicks {
  if (!book) return pending;
  const out: Record<number, number> = {};
  for (const [c, row] of Object.entries(pending)) if (book.picks[Number(c)] !== row) out[Number(c)] = row;
  return out;
}

/** One look at the rollup's clock: the time it stamped on the Duel's last tick (unix seconds) and when this browser read it (`deviceNow()`, ms). */
export interface ClockSighting {
  rollupS: number;
  seenMs: number;
}

/** How many recent sightings count. */
export const CLOCK_WINDOW = 12;

/**
 * How far the rollup's clock runs ahead of this browser's (ms; negative when behind): add it to
 * `deviceNow()` to get rollup time. A stamp is whole seconds and reaches the browser a little after
 * it was made, so every sighting reads low; the best of the recent ones has the least delay, and
 * half a second is added back for the stamp's lost fraction. Zero without any sighting.
 */
export function clockOffsetMs(sightings: ClockSighting[]): number {
  if (!sightings.length) return 0;
  const best = Math.max(...sightings.map((s) => s.rollupS * 1000 - s.seenMs));
  return Math.round(best + 500);
}

/** The stamps a page has seen on the Duel: the last one, and when it saw each recent one arrive. */
export interface StampLog {
  last: number | null;
  sightings: ClockSighting[];
}

export const NO_STAMPS: StampLog = { last: null, sightings: [] };

/**
 * The log with the Duel's last tick as just read. Only a stamp the page saw change tells the time. The first one it reads may be
 * of any age: 0 before the first tick, or long past on a page opened while the price feed is stalled, when no tick lands.
 */
export function seeStamp(log: StampLog, s: ClockSighting): StampLog {
  if (log.last !== null && s.rollupS <= log.last) return log;
  return { last: s.rollupS, sightings: log.last === null ? log.sightings : [...log.sightings, s].slice(-CLOCK_WINDOW) };
}

export interface GridInputs {
  mine: number[];
  theirs: number[];
  final: { you: number; them: number } | null;
}

/** What `GridScreen` shows for one Player, from the Duel, their Book and their unconfirmed picks. */
export function gridInputs(duel: Duel, seat: 0 | 1, book: Book | null, pending: PendingPicks): GridInputs {
  const over = duel.status === STATUS.over;
  return {
    mine: mergePicks(book, duel.revealed[seat], over ? {} : pending),
    theirs: duel.revealed[1 - seat],
    final: over ? { you: duel.scores[seat], them: duel.scores[1 - seat] } : null,
  };
}

/** The end of a Match in words: who won, or that it was a draw. */
export const isDraw = (duel: Duel): boolean => duel.status === STATUS.over && duel.winner === DRAW;

export { canFinalizeTable as canFinalize } from "./chain";
