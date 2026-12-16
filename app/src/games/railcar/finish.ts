/**
 * Finishing a ride after Impact, from any page of a Player the result pays, and from the keeper's safety sweep: Railcar's
 * `reveal_ride` (the ride for the round history, once per car) and `finalize` (core burns the entries and gives the last three
 * off their TXP, or refunds every seat), or core's refund once the car's refund time has passed with no result; then, for a
 * refunding car, `refund_many_seat_page` for each page that still holds a taken seat; and the closes of a Closed car (its seat
 * marks, its pages, the car, and after a refund Railcar's Car). Every step is permissionless: `caller` is the relayer (the
 * page's seat key vouches for the request), so a Player's wallet signs none of it. Idempotent: two pages finishing the same
 * car only race to the same state. Each step sends only the instructions `finish-steps.ts` lists for it.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { loadCar, closeIxs, placedAccountsFor, refundIxs } from "../../lib/chain/many-seat-plan";
import { MAX_MANY_SEAT_BATCH, boardingEnds, refundCarIx } from "../../lib/chain/many-seat";
import type { Reader } from "../../lib/chain/tx-fit";
import { carPda, closeRailcarCarIx, decodeCarAccount, finalizeIx, placedAccounts, revealRideIx, type TableView } from "./chain";
import { assertStepIxs, type FinishStep } from "./finish-steps";

export type { FinishStep } from "./finish-steps";

export interface RideFinishDeps {
  read: Reader;
  /** Who calls and pays every step: the relayer when sponsored. */
  caller: PublicKey;
  /** The car and its core Match. */
  carNo: bigint;
  match: PublicKey;
  /** The Table as base holds it when it is this car's ride, over; null when base does not have the result yet (finalize reads it). */
  committed(): Promise<TableView | null>;
  /** Whether these instructions fit one transaction together, as the sender compiles it. */
  fitsTx(ixs: TransactionInstruction[]): boolean;
  send(ixs: TransactionInstruction[], step: FinishStep): Promise<unknown>;
  /** Stops after this many sends (a page does a share and leaves the rest to the next poll). */
  maxSends?: number;
  /** Unix seconds now: from the car's refund time on, a car with no result is refunded through core. */
  now: number;
  /** Also close Railcar's Car after a core refund (`close-ride`): the keeper's sweep, which pays itself; no seat key can vouch for it. */
  closeRide?: boolean;
  /**
   * The Tournaments a finalize must open first may go in their own transaction (`open`) when they do not fit with it: the
   * keeper's sweep, which pays itself. Without it the finish waits (`tournament`) for the keeper's Tournament run to open them:
   * the sponsor pays for an open only in front of what needs it.
   */
  opensAlone?: boolean;
}

export interface FinishResult {
  done: boolean;
  sent: FinishStep[];
  /** Why it stopped before the end (nothing to do yet, the send cap). */
  waiting?: "not-committed" | "cap" | "no-car" | "tournament";
}

/** Groups `ixs` into as few transactions as fit, in order, none longer than the sponsor's many-seat batch limit. */
export function packIxs(ixs: TransactionInstruction[], fitsTx: (ixs: TransactionInstruction[]) => boolean, max = MAX_MANY_SEAT_BATCH): TransactionInstruction[][] {
  const out: TransactionInstruction[][] = [];
  for (const ix of ixs) {
    const last = out.at(-1);
    if (last && last.length < max && fitsTx([...last, ix])) last.push(ix);
    else out.push([ix]);
  }
  return out;
}

export async function finishRide(d: RideFinishDeps): Promise<FinishResult> {
  const sent: FinishStep[] = [];
  const cap = d.maxSends ?? Number.MAX_SAFE_INTEGER;
  const send = async (ixs: TransactionInstruction[], step: FinishStep) => {
    assertStepIxs(step, ixs);
    await d.send(ixs, step);
    sent.push(step);
  };
  for (;;) {
    if (sent.length >= cap) return { done: false, sent, waiting: "cap" };
    const l = await loadCar(d.read, d.match);
    if (!l) {
      // After a core refund Railcar's Car is still open (finalize closes it otherwise): it closes once core's car is gone.
      const [info] = await d.read.many([carPda(d.carNo)]);
      const car = info && decodeCarAccount(info.data);
      if (!d.closeRide || !car || !car.tesoroMatch.equals(d.match)) return { done: true, sent };
      await send([closeRailcarCarIx(d.caller, { ...car, carNo: d.carNo })], "close-ride");
      continue;
    }
    switch (l.car.stage) {
      case "boarding":
        // Core's boarding has ended and the car never left: nobody can join or depart it any more, so anyone refunds it.
        if (d.now < boardingEnds(l.car)) return { done: false, sent, waiting: "no-car" };
        await send([refundCarIx(d.caller, l.car)], "refund");
        break;
      case "departed": {
        if (d.now >= l.car.refundAfter) {
          await send([refundCarIx(d.caller, l.car)], "refund");
          break;
        }
        const table = await d.committed();
        if (!table) return { done: false, sent, waiting: "not-committed" };
        const [info] = await d.read.many([carPda(d.carNo)]);
        if (!info) return { done: false, sent, waiting: "no-car" };
        const car = decodeCarAccount(info.data);
        if (!car.revealed) {
          await send([revealRideIx(d.caller, { ...car, carNo: d.carNo }, l.car.pages)], "reveal");
          break;
        }
        const placed = table.outcome === "placed" ? await placedAccountsFor(d.read, l.car, placedAccounts(table), d.caller, d.now) : { prefix: [], remaining: [] };
        const finalize = finalizeIx(d.caller, { ...car, carNo: d.carNo }, l.car.pages, placed.remaining);
        if (placed.prefix.length > 0 && !d.fitsTx([...placed.prefix, finalize])) {
          // A full car near a Tournament's end (ticket 19). Opened already in this run: the read still shows the old latest.
          if (!d.opensAlone || sent.includes("open")) return { done: false, sent, waiting: "tournament" };
          await send(placed.prefix, "open");
          break;
        }
        await send([...placed.prefix, finalize], "finalize");
        break;
      }
      case "refunding": {
        const pages = refundIxs(d.caller, l);
        if (!pages.length) return { done: false, sent, waiting: "no-car" };
        for (const ix of pages) {
          if (sent.length >= cap) return { done: false, sent, waiting: "cap" };
          await send([ix], "refund-page");
        }
        break;
      }
      case "closed": {
        const ixs = await closeIxs(d.read, d.caller, l);
        for (const group of packIxs(ixs, d.fitsTx)) {
          if (sent.length >= cap) return { done: false, sent, waiting: "cap" };
          await send(group, "close");
        }
        break;
      }
    }
  }
}

/** A car this page sent core's refund for, kept until its Table has passed it over. */
export interface PendingSkip {
  carNo: bigint;
  table: number;
  match: PublicKey;
}

/**
 * What the page does for a pending car, on its own, apart from the sponsored finisher (which may fail or resume on a later
 * poll): `skip` while the Table still waits for the car and core's refund receipt exists (`skip_car`, by the page key: it is
 * permissionless); `done` once the Table has moved past it (by this page, another, or the keeper); `wait` otherwise. The
 * receipt is read only while the Table waits for the car. The Car's own close is the keeper's (`SWEEP_ONLY_STEPS`): no seat
 * key can vouch for `close_car`.
 */
export async function pendingSkipStep(t: TableView | null, pending: PendingSkip, receipt: () => Promise<boolean>): Promise<"skip" | "done" | "wait"> {
  if (!t) return "wait";
  if (t.nextCar > pending.carNo) return "done";
  const waiting = t.nextCar === pending.carNo && (t.phase === "idle" || t.carNo !== pending.carNo);
  return waiting && (await receipt()) ? "skip" : "wait";
}

export interface PendingSkipDeps {
  /** The cars this page sent core's refund for, by car number; a car leaves once its Table has moved past it. */
  pending: Map<string, PendingSkip>;
  table(index: number): Promise<TableView | null>;
  receipt(match: PublicKey): Promise<boolean>;
  /** `skip_car` by the page key. */
  skip(p: PendingSkip): Promise<unknown>;
  /** The page's step retry: a car whose read or skip failed waits its backoff; a `wait` is neither a success nor a failure. */
  retry: { ready(key: string, nowMs: number): boolean; succeeded(key: string, nowMs: number): void; failed(key: string, error: unknown, nowMs: number): void };
  now(): number;
}

/** One polling round over the pending cars (`PENDING_SKIP_POLL_MS`); returns each car's step. */
export async function checkPendingSkips(d: PendingSkipDeps): Promise<Record<string, "skip" | "done" | "wait">> {
  const out: Record<string, "skip" | "done" | "wait"> = {};
  for (const [no, p] of [...d.pending]) {
    const key = `skip:${no}`;
    if (!d.retry.ready(key, d.now())) continue;
    try {
      const step = await pendingSkipStep(await d.table(p.table), p, () => d.receipt(p.match));
      out[no] = step;
      if (step === "done") d.pending.delete(no);
      if (step === "skip") {
        await d.skip(p);
        d.retry.succeeded(key, d.now());
      }
    } catch (e) {
      d.retry.failed(key, e, d.now());
    }
  }
  return out;
}

/** How often a page looks at the cars it has a skip pending for. */
export const PENDING_SKIP_POLL_MS = 5_000;
