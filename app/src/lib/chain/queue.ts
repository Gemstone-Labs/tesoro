import { SendUnclearError, TxExpiredError, TxFailedError } from "../../games/block-puzzle/tx";
import { AgeRequiredError } from "@/lib/age";
import type { GameId } from "@/lib/mock/types";
import type { ChainMatch } from "./read";

/**
 * Queue entry, independent of RPC so it can be tested with stubbed sends.
 *
 * A send throws only once its outcome is known or nobody can say (`SendUnclearError`); the Match itself then has the last word.
 * Only a definite failure moves on to the next Match; anything unclassified stops, so a Player is
 * never left in one Match while the app opens a second.
 */
/** One side of a Match as tesoro_core compares them: TesoroAccount keys of who plays and who pays the entry. */
export interface SideKeys {
  player: string;
  funder: string;
}

/**
 * Whether `entrant` may take the open seat against `seat`. tesoro_core's `join` refuses it (SelfMatch) for the same
 * Player, the same funder, or the opener's own Backer, so a Backer never plays the Player they fund.
 */
export function canJoinSeat(seat: SideKeys, entrant: SideKeys): boolean {
  return entrant.player !== seat.player && entrant.funder !== seat.funder && entrant.player !== seat.funder;
}

/** Whether a new entry may go into a Match: Trading Duel plays SOL only (`meta.asset` 0), so a Match opened on another asset before is never joined. */
export const enterable = (game: GameId, asset: number): boolean => game !== "trading-duel" || asset === 0;

export interface QueueDeps {
  game: GameId;
  entry: number;
  /** Who enters and who pays: seats tesoro_core would refuse to this pair are skipped. */
  entrant?: SideKeys;
  /** Open Queue Match keys at this entry, oldest first. A list read: it may lag the chain. */
  listCandidates(): Promise<string[]>;
  /** Players waiting in this Game's Queue at any entry whom this Player could play (the Lobby's "N waiting"). A list read. */
  waiting?(): Promise<number>;
  /** Fresh read of one Match as this Account sees it. */
  readMatch(id: string): Promise<ChainMatch | null>;
  join(id: string): Promise<unknown>;
  open(id: string): Promise<unknown>;
  /** Matches of this game the Player is seated in and still has to play, read fresh. */
  unfinished(): Promise<ChainMatch[]>;
  /** The Match this Account's last Queue entry of this Game went into, if recent: read fresh, since the list read lags (ticket 63). */
  recentEntry?(): string | null;
  /** Resolves once this Player's last entry, sent by a page that never learnt what became of it, has landed or no longer can: with its Match when it landed. Throws while nobody can say. */
  settleLast?(): Promise<string | null>;
  /** Keeps the Match an entry is about to be sent for, so the next one reads it first (`recentEntry`). */
  rememberEntry?(id: string): void;
  /** The key of the Match `open` is about to create (`<opener>-<n>` from the opener's counter). */
  newId(): string | Promise<string>;
  /** After a definite failure: false when the entry itself can no longer be used (a spent Offer). */
  canRetry?(): Promise<boolean>;
  onStep?(s: string): void;
  now?(): number;
}

export interface Entered {
  /** The Match key. */
  id: string;
  /** "existing": the Player still has this Match to play, so nothing new was entered. */
  via: "joined" | "opened" | "existing";
}

/** An entry whose fate nobody could tell. Nothing else is entered while it stands. */
export class QueueUnconfirmedError extends Error {
  constructor(
    readonly matchId: string,
    cause: unknown,
  ) {
    super("Your entry was sent but Solana has not confirmed it yet. Check Continue in the Lobby in a minute before entering again.", { cause });
  }
}

export type SendResult = "landed" | "failed" | "unknown";

/** Classifies a send that threw. `seated` tells whether the fresh Match shows the send took effect. */
export async function classifySend(d: Pick<QueueDeps, "readMatch">, e: unknown, id: string, seated: (m: ChainMatch) => boolean): Promise<SendResult> {
  if (e instanceof TxFailedError || e instanceof TxExpiredError) return "failed";
  if (!(e instanceof SendUnclearError)) return "unknown";
  const m = await d.readMatch(id).catch(() => null);
  return m && seated(m) ? "landed" : "unknown";
}

/** What an entry of unknown fate throws: anything thrown before a send stays itself. */
export const unknownEntry = (id: string, e: unknown): unknown => (e instanceof SendUnclearError ? new QueueUnconfirmedError(id, e) : e);

const SLOW_SEND_MS = 15_000;
/** Runs one send and tells the Player when it takes long: its outcome is being waited for. */
async function sent<T>(d: Pick<QueueDeps, "onStep">, send: Promise<T>): Promise<T> {
  const slow = setTimeout(() => d.onStep?.("Confirming your entry on Solana…"), SLOW_SEND_MS);
  try {
    return await send;
  } finally {
    clearTimeout(slow);
  }
}

const READS_PER_ROUND = 6;
/** findQueue skips Matches this close to their refund deadline. */
const MIN_LEFT_SECS = 60;

function joinable(d: QueueDeps, m: ChainMatch, now: number): boolean {
  return (
    m.status === "open" &&
    m.game === d.game &&
    m.entry === d.entry &&
    !m.challenge &&
    m.seat === null &&
    m.backerSeat === null &&
    m.deadline > now + MIN_LEFT_SECS &&
    (!d.entrant || !m.sides[0] || canJoinSeat(m.sides[0], d.entrant)) &&
    enterable(d.game, m.asset)
  );
}

/** The oldest listed Match not tried yet that a fresh read still shows as joinable. */
async function nextCandidate(d: QueueDeps, tried: Set<string>): Promise<string | null> {
  const ids = (await d.listCandidates()).filter((id) => !tried.has(id)).slice(0, READS_PER_ROUND);
  const now = Math.floor((d.now?.() ?? Date.now()) / 1000);
  for (const id of ids) {
    const m = await d.readMatch(id);
    if (m && joinable(d, m, now)) return id;
    tried.add(id);
  }
  return null;
}

/** The Match this Player is already in for this Game, from the last entry or a fresh read; null when free to enter. Throws when that cannot be told. */
export async function existingEntry(d: QueueDeps): Promise<Entered | null> {
  const recent = (await d.settleLast?.()) ?? d.recentEntry?.() ?? null;
  const last = recent ? await d.readMatch(recent) : null;
  if (recent && last && last.game === d.game && last.seat !== null && last.running === null && (last.status === "open" || last.status === "active")) return { id: recent, via: "existing" };
  const before = (await d.unfinished())[0];
  return before ? { id: before.id, via: "existing" } : null;
}

/** Joins the oldest joinable open Match at this entry, or null when none could be joined. Throws when a send's fate is unknown. */
export async function tryJoin(d: QueueDeps): Promise<Entered | null> {
  const step = d.onStep ?? (() => undefined);
  const tried = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt++) {
    step("Looking for an opponent…");
    const id = await nextCandidate(d, tried);
    if (id === null) return null;
    tried.add(id);
    step("Joining a Match…");
    d.rememberEntry?.(id);
    try {
      await sent(d, d.join(id));
      return { id, via: "joined" };
    } catch (e) {
      const r = await classifySend(d, e, id, (m) => m.seat !== null);
      if (r === "landed") return { id, via: "joined" };
      if (r === "unknown") throw unknownEntry(id, e);
      // A join that failed while this Player holds the seat (another of their entries got there first) is their Match (ticket 63).
      if ((await d.readMatch(id).catch(() => null))?.seat != null) return { id, via: "joined" };
      if (d.canRetry && !(await d.canRetry())) throw e;
    }
  }
  return null;
}

/** Opens a Match of this Game and waits in it. */
export async function openQueueMatch(d: QueueDeps): Promise<Entered> {
  const step = d.onStep ?? (() => undefined);
  step("Opening a Match…");
  const id = await d.newId();
  d.rememberEntry?.(id);
  try {
    await sent(d, d.open(id));
  } catch (e) {
    const r = await classifySend(d, e, id, (m) => m.seat === 0);
    if (r !== "landed") throw r === "unknown" ? unknownEntry(id, e) : e;
  }
  return { id, via: "opened" };
}

/** Queue: join the oldest open Match at this entry from another Account, else open one. */
export async function queueEntry(d: QueueDeps): Promise<Entered> {
  const before = await existingEntry(d);
  if (before) return before;
  const joined = await tryJoin(d);
  if (joined) return joined;
  const after = (await d.unfinished())[0];
  if (after) return { id: after.id, via: "existing" };
  return openQueueMatch(d);
}

/** What `mergeQueue` needs beyond a Queue entry: the way out of the Player's own waiting Match. */
export interface MergeDeps extends QueueDeps {
  /** Cancels the Player's own unjoined Match (opener refund). The Match then refunds in steps: it stays unfinished until they are done. */
  refund(id: string): Promise<unknown>;
  /** Sends those steps (the chunks and the close), so the entry is free again. Not awaited by the join; best effort, the sweep is the fallback. */
  finish?(id: string): Promise<unknown>;
  /** Throws when the Player could not enter another Match right now (their 18+ confirmation): they then keep the Match they wait in. */
  mayEnter?(): Promise<void>;
  /** Called once a move is certain, just before the refund (the page then shows that it is moving). */
  onMove?(): void;
  /** Waits `ms` (tests make it instant). */
  pause?(ms: number): Promise<void>;
}

export type Merged = { moved: false } | { moved: true; entered: Entered };

/**
 * Queue order, oldest first: when the Match opened, then the Match key. Every page sorts the same way, so for any two
 * waiting openers exactly one is younger.
 */
export const isOlder = (a: Pick<ChainMatch, "openedAt" | "id">, b: Pick<ChainMatch, "openedAt" | "id">): boolean => a.openedAt < b.openedAt || (a.openedAt === b.openedAt && a.id < b.id);

/** A Match that is the Player's own, unjoined, unbacked Queue Match: the only kind that may move. */
export const canMove = (m: ChainMatch): boolean => m.status === "open" && m.seat === 0 && !m.challenge && m.opponent === null && m.backing === null && m.backerSeat === null;

/** The oldest open Match older than `mine` that this Player may take a seat in, else null. */
async function olderCandidate(d: QueueDeps, mine: ChainMatch): Promise<string | null> {
  const now = Math.floor((d.now?.() ?? Date.now()) / 1000);
  const ids = (await d.listCandidates()).filter((id) => id !== mine.id).slice(0, READS_PER_ROUND);
  for (const id of ids) {
    const m = await d.readMatch(id);
    if (m && isOlder(m, mine) && joinable(d, m, now)) return id;
  }
  return null;
}

/** How long a refunded Player keeps trying to join: the entry comes back once the refund's chunks land, and a just-opened Match may not be joinable for a few seconds. */
const REFUND_WAIT_MS = 90_000;
const REFUND_POLL_MS = 2_000;

/**
 * Two Players who enter the Queue within a moment of each other can each open a Match, because neither list shows the
 * other's yet. While a Player waits alone, this looks for an OLDER open Match to take instead. Only the younger of two
 * waiting Matches ever moves, so the two can never move at once and the older one stays put.
 *
 * The refund gives up the Player's place, so before it `mayEnter` makes sure they can take another.
 *
 * Order: refund first, then join (through `queueEntry`), never join then refund. `refund_match` closes the Match to joiners
 * at once (it is Refunding; `finish` then pays the entry back in chunks), so from that instant the Player cannot be seated in
 * two Matches, whereas joining first would leave a window in which a third Player can take the abandoned seat. The join
 * does not wait for the entry to come back: it draws on the Player's other Gemas, and when that fails it retries for up to
 * 90 s (the entry returns, a just-opened Match becomes joinable). A refund that fails because someone just joined leaves the Player where they are.
 */
export async function mergeQueue(d: MergeDeps, mine: ChainMatch): Promise<Merged> {
  if (!canMove(mine) || mine.game !== d.game || mine.entry !== d.entry) return { moved: false };
  if ((await olderCandidate(d, mine)) === null) return { moved: false };
  try {
    await d.mayEnter?.();
  } catch {
    return { moved: false };
  }

  d.onMove?.();
  d.onStep?.("Found an older Match…");
  try {
    await d.refund(mine.id);
  } catch (e) {
    const r = await classifySend(d, e, mine.id, (m) => m.status !== "open");
    if (r === "unknown") throw unknownEntry(mine.id, e);
    const now = await d.readMatch(mine.id).catch(() => null);
    // Failed and still waiting (or paired meanwhile): stay. Only a refund that took effect moves on.
    if (r === "failed" && (now === null || now.status === "open" || now.opponent !== null)) return { moved: false };
  }
  // Pay the refunded entry back now, alongside the join: no keeper does it any more (ticket 61). A join that needs those Gemas
  // fails until they are back and is retried below, so the older opener is not kept waiting when other Gemas cover the entry.
  void d.finish?.(mine.id).catch(() => undefined);
  // The Match being refunded still counts as unfinished until it closes: it is not the Match this Player is in.
  const next: QueueDeps = {
    ...d,
    unfinished: async () => (await d.unfinished()).filter((m) => m.id !== mine.id),
    settleLast: async () => {
      const landed = await d.settleLast?.();
      return landed && landed !== mine.id ? landed : null;
    },
  };
  const pause = d.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let waited = 0; ; waited += REFUND_POLL_MS) {
    try {
      return { moved: true, entered: await queueEntry(next) };
    } catch (e) {
      // An unsettled send must not be repeated, and a missing 18+ confirmation does not fix itself; anything else (too few free Gemas while the entry is on its way back, a Match
      // not joinable yet) is tried again for a while. The entry is already refunded, so there is nothing else to undo.
      if (e instanceof QueueUnconfirmedError || e instanceof AgeRequiredError || waited >= REFUND_WAIT_MS) throw e;
      await pause(REFUND_POLL_MS);
    }
  }
}
