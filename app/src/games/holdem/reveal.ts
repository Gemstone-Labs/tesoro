import { programErrorName } from "../../lib/chain/program-errors";
import { HOLDEM_PROGRAM_ID, STATUS, type Table } from "./chain";

/**
 * The pause before the cards turn, ms: once the page has shown a closed street, it shows what the reveal brought no sooner
 * than this, so the pause reads the same on a fast and a slow connection. The reveal itself is sent at once.
 */
export const REVEAL_PAUSE_MS = 600;
/** `reveal` landed in the slot the street closed in: how long before it is sent again, ms. */
export const REVEAL_RETRY_MS = 120;
/** How often one call sends `reveal` again for `RevealTooSoon` before leaving it to the next read. */
export const REVEAL_TRIES = 5;

/** A live table whose closed street waits for `reveal`. */
export const owesReveal = (t: Pick<Table, "status" | "revealOwed">) => t.status === STATUS.live && t.revealOwed;

interface RevealIo {
  /** Sends `reveal` and resolves once it is confirmed. */
  reveal: () => Promise<unknown>;
  /** The table as the rollup has it now. */
  read: () => Promise<Table | null>;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Sends the reveal a closed street is owed and returns the table after it. Both Players' pages and the keeper send it, so
 * losing the race is normal: the program then answers `NothingToReveal`, or `NotLive` when the winner's reveal ended the
 * Match, and the table read again says so. A reveal that lands in the slot the street closed in is refused with
 * `RevealTooSoon` and sent again. Any other failure is thrown only while the reveal is still owed.
 */
export async function sendReveal(io: RevealIo): Promise<Table | null> {
  for (let i = 0; i < REVEAL_TRIES; i++) {
    try {
      await io.reveal();
      return io.read();
    } catch (e) {
      if (programErrorName(e, HOLDEM_PROGRAM_ID.toBase58()) === "RevealTooSoon") {
        await io.sleep(REVEAL_RETRY_MS);
        continue;
      }
      const t = await io.read();
      if (t && owesReveal(t)) throw e;
      return t;
    }
  }
  return io.read();
}

/**
 * How long the page still holds back a read that differs from `shown`, ms. While a street is closed only its reveal changes
 * the hand, so a different read is what the reveal brought: it waits until `REVEAL_PAUSE_MS` after the closed street was
 * shown at `shownAtMs`. Any other read is shown at once.
 */
export function revealHoldMs(shown: Pick<Table, "status" | "revealOwed"> | null, shownAtMs: number, nowMs: number): number {
  if (!shown || !owesReveal(shown)) return 0;
  return Math.max(0, shownAtMs + REVEAL_PAUSE_MS - nowMs);
}

/**
 * Puts table reads on screen in order, each once: `show` gets a read whose `key` differs from the one on screen. What comes
 * after a closed street waits for the pause; reads that arrive during the pause replace the waiting one, and the newest is
 * shown when it ends.
 */
export function revealPacer<T extends Pick<Table, "status" | "revealOwed">>(show: (t: T) => void, key: (t: T) => string, now: () => number = Date.now) {
  let shown: { key: string; table: T; at: number } | null = null;
  let held: { table: T; timer: ReturnType<typeof setTimeout> } | null = null;
  const put = (t: T) => {
    held = null;
    shown = { key: key(t), table: t, at: now() };
    show(t);
  };
  return {
    apply(t: T) {
      if (held) {
        held.table = t;
        return;
      }
      if (shown && key(t) === shown.key) return;
      const wait = revealHoldMs(shown?.table ?? null, shown?.at ?? 0, now());
      if (wait <= 0) return put(t);
      const entry = { table: t, timer: setTimeout(() => put(entry.table), wait) };
      held = entry;
    },
    /** Whether a newer table than the one on screen waits for the pause. */
    holding: () => held !== null,
    stop() {
      if (held) clearTimeout(held.timer);
      held = null;
    },
  };
}

/** One table read, in the order the page may show reads: the rollup slot it was taken at, then the order the requests began. */
export interface ReadOrder {
  slot: number;
  seq: number;
}

/**
 * Keeps table reads in order when several requests are in flight (the driver, the fast reader and a decision each read on
 * their own). `begin()` marks a request when it starts; `accept(t, seq)` is true only for a read newer than every read
 * accepted before: taken at a later slot, or at the same slot by a request that began later. An older answer that arrives
 * late is dropped and never replaces what the page shows.
 */
export function readOrder() {
  let next = 0;
  let last: ReadOrder = { slot: -1, seq: -1 };
  let closed = false;
  return {
    begin: () => ++next,
    /** The Match is settled and its final board is shown: no rollup read is accepted from here on, whenever it was asked. */
    close() {
      closed = true;
    },
    accept(t: Pick<Table, "readSlot">, seq: number): boolean {
      if (closed) return false;
      const slot = t.readSlot ?? last.slot;
      if (slot < last.slot || (slot === last.slot && seq <= last.seq)) return false;
      last = { slot, seq };
      return true;
    },
  };
}

/**
 * One reveal in flight per closed street, whoever asks: the driver, the fast reader and the decision that closed the street
 * all call `kick` and never wait for it, so a confirmation that is slow to arrive holds up nothing else on the page. A
 * reveal that fails is forgotten and the next read that still shows the street closed starts it again.
 */
export function sharedReveal<K>(send: (key: K) => Promise<unknown>) {
  const flying = new Map<string, Promise<void>>();
  return {
    kick(id: string, key: K): void {
      if (flying.has(id)) return;
      const run = Promise.resolve()
        .then(() => send(key))
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => flying.delete(id));
      flying.set(id, run);
    },
    busy: (id: string) => flying.has(id),
  };
}

/** Names one closed street of one Match on a table: the reveal it is owed is the same for every reader. */
export const closedStreetId = (t: Pick<Table, "generation" | "index" | "epoch" | "handNo" | "phase" | "closedSlot">) => `${t.generation}:${t.index}:${t.epoch}:${t.handNo}:${t.phase}:${t.closedSlot}`;
