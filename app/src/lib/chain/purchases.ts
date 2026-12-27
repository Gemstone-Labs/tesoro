import { PURCHASES_CLOSED_CODE, PURCHASES_UNCONFIRMED, PurchasesClosedError } from "./purchases-closed";
import { SponsorError } from "./sponsor-client";
import { fetchInTime } from "../time-limit";

/** Client side of the purchases switch (`TESORO_PURCHASES_CLOSED` on the app's server, app/src/app/api/sponsor/purchases/route.ts). */
export const PURCHASES_ROUTE = "/api/sponsor/purchases";
const ANSWER_LIMIT_MS = 10_000;

/** The server's last answer: false until it gave one. The screens show it; a purchase asks again (`requirePurchasesOpen`). */
let paused = false;
const listeners = new Set<() => void>();
function learned(closed: boolean): void {
  if (closed === paused) return;
  paused = closed;
  for (const heard of listeners) heard();
}

export const purchasesPaused = (): boolean => paused;
export function onPurchases(heard: () => void): () => void {
  listeners.add(heard);
  return () => void listeners.delete(heard);
}
export const resetPurchasesForTest = (): void => void (paused = false);

/** Asks the server whether buying is stopped. Throws, and leaves the last answer, when it does not say. */
export async function readPurchases(): Promise<boolean> {
  const res = await fetchInTime(PURCHASES_ROUTE, { cache: "no-store" }, ANSWER_LIMIT_MS);
  const { closed } = (res.ok ? await res.json() : {}) as { closed?: unknown };
  if (typeof closed !== "boolean") throw new Error(`The purchases switch was not read (${res.status}).`);
  learned(closed);
  return closed;
}

/** Goes on only when the app's server says, now, that Gemas are on sale. Otherwise it throws, also when nobody can say. */
export async function requirePurchasesOpen(): Promise<void> {
  const closed = await readPurchases().catch((cause: unknown) => {
    throw new Error(PURCHASES_UNCONFIRMED, { cause });
  });
  if (closed) throw new PurchasesClosedError();
}

/** The server refused a purchase because buying stopped after the page last asked: no other way to pay is tried. */
export function stopForPurchases(e: unknown): void {
  if (!(e instanceof SponsorError) || e.code !== PURCHASES_CLOSED_CODE) return;
  learned(true);
  throw new PurchasesClosedError({ cause: e });
}
