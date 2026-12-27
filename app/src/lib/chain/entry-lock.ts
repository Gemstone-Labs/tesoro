import type { GameId } from "@/lib/mock/types";
import { keepSafe, readSafe } from "@/lib/storage";

export type Locks = { request<T>(name: string, fn: () => Promise<T>): Promise<T> };

/** The lock one Account's Queue entry for one Game holds, across this browser's tabs and page instances. */
export const queueLockName = (account: string, game: GameId) => `tesoro-queue-entry-${account}-${game}`;

/**
 * Runs `fn` while holding `name`: a second entry of the same Account and Game waits for the first, then finds the Match it
 * entered (`queueEntry` returns it as "existing") instead of joining or opening another (ticket 63). Without Web Locks it runs at once.
 */
export function withEntryLock<T>(name: string, fn: () => Promise<T>, locks: Locks | undefined = typeof navigator === "undefined" ? undefined : (navigator.locks as Locks | undefined)): Promise<T> {
  return locks ? locks.request(name, fn) : fn();
}

const RECENT_KEY = "tesoro:queue-entry";
/** How long the last entry is checked first: longer than the list read can lag, shorter than a Match. */
export const RECENT_ENTRY_MS = 10 * 60_000;

const recentEntries = () => readSafe(RECENT_KEY, (text) => JSON.parse(text ?? "{}") as Record<string, { id: string; at: number }>);

/** Remembers the Match an entry is about to be sent for, for this browser's next entry under the same lock name. Throws when it cannot: the entry must then not be sent. */
export function rememberQueueEntry(name: string, id: string, now = Date.now()): void {
  keepSafe(RECENT_KEY, JSON.stringify({ ...recentEntries(), [name]: { id, at: now } }));
}

/** The Match the last Queue entry under `name` went into, while recent. Throws when the browser does not say. */
export function recentQueueEntry(name: string, now = Date.now()): string | null {
  const hit = recentEntries()[name];
  return hit && typeof hit.id === "string" && now - hit.at < RECENT_ENTRY_MS ? hit.id : null;
}

/** Forgets what is remembered under `name`, once its entry has landed. */
export function forgetQueueEntry(name: string): void {
  try {
    rememberQueueEntry(name, "", 0);
  } catch {
    // It landed: that must not read as a failure. Kept, it only leads back to that Match while it is open.
  }
}

/**
 * Runs `fn` while holding every lock in `names`, taken in the order given. Callers pass the Games in one fixed order, so two
 * Quick plays (or a Quick play and a single-Game entry) can never wait on each other.
 */
export function withEntryLocks<T>(names: string[], fn: () => Promise<T>, locks?: Locks): Promise<T> {
  return names.reduceRight<() => Promise<T>>((inner, name) => () => withEntryLock(name, inner, locks), fn)();
}
