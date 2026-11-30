/**
 * Finishing a ride after Impact, from any page of a Player the result pays, and from the keeper's safety sweep: Railcar's
 * `reveal_ride` (the ride for the round history, once per car) and `finalize` (core freezes the result), or core's refund
 * once the car's refund time has passed with no result; then room for winners whose stores are short, every settle chunk
 * the shared planner sizes (to the compute target when `simulate` is given), each after the checkpoint pages its fee cut
 * needs (`cutPageIxs`, as head-to-head's finish creates them), every seat close, the core car's close and,
 * after a core refund, Railcar's Car. Every step is permissionless: `caller` is the relayer (the page's seat key vouches
 * for the request), so a Player's wallet signs none of it. Idempotent: two pages finishing the same car only race to the
 * same state. Each step sends only the instructions `finish-steps.ts` lists for it.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { MAX_SEAT_CHUNK_STEPS, refundCarIx, seatMarkPda } from "../../lib/chain/many-seat";
import { aheadOf, closeIxs, loadCar, planSeatChunk, roomIxs, sourcesOf } from "../../lib/chain/many-seat-plan";
import { cutPageIxs, type ComputeMeasure, type Core, type Reader } from "../../lib/chain/settle-plan";
import { carPda, closeRailcarCarIx, decodeCarAccount, finalizeIx, revealRideIx, type TableView } from "./chain";
import { assertStepIxs, type FinishStep } from "./finish-steps";

export type { FinishStep } from "./finish-steps";

export interface RideFinishDeps {
  read: Reader;
  core: Core;
  /** Who calls and pays every step: the relayer when sponsored. */
  caller: PublicKey;
  /** The car and its core Match. */
  carNo: bigint;
  match: PublicKey;
  /** Whether base holds the Table with this car's ride over (finalize reads it). */
  committed(): Promise<boolean>;
  /** Whether one step fits a transaction as the sender compiles it. */
  fits(ix: TransactionInstruction): boolean;
  /** Whether these instructions fit one transaction together (the page's seat close with the car's); assumed when absent. */
  fitsTx?(ixs: TransactionInstruction[]): boolean;
  /** The page's own Account: its seat closes last, with the car (after it closes, the seat key names no seat in the car). */
  mine?: PublicKey;
  send(ixs: TransactionInstruction[], step: FinishStep): Promise<unknown>;
  /** A dry run of a chunk (null when unknown): chunks take fewer steps while it runs out of compute or is over the target. */
  simulate?(ix: TransactionInstruction): Promise<ComputeMeasure>;
  /** Stops after this many sends (a page does a share and leaves the rest to the next poll). */
  maxSends?: number;
  /** Unix seconds now: from the car's refund time on, a car with no result is refunded through core. */
  now?: number;
  /** Also close Railcar's Car after a core refund (`close-ride`): the keeper's sweep, which pays itself; no seat key can vouch for it. */
  closeRide?: boolean;
}

export interface FinishResult {
  done: boolean;
  sent: FinishStep[];
  /** Why it stopped before the end (nothing to do yet, a missing book, the send cap). */
  waiting?: "not-committed" | "missing-book" | "cap" | "no-car" | "car-close-left";
}

export async function finishRide(d: RideFinishDeps): Promise<FinishResult> {
  const sent: FinishStep[] = [];
  const cap = d.maxSends ?? Number.MAX_SAFE_INTEGER;
  let roomDone = false;
  const send = async (ixs: TransactionInstruction[], step: FinishStep) => {
    assertStepIxs(step, ixs);
    await d.send(ixs, step);
    sent.push(step);
  };
  for (;;) {
    if (sent.length >= cap) return { done: false, sent, waiting: "cap" };
    const l = await loadCar(d.read, d.match);
    if (!l || l.car.stage === "closed") {
      // After a core refund Railcar's Car is still open (finalize closes it otherwise): it closes once core's car has.
      const [info] = await d.read.many([carPda(d.carNo)]);
      const car = info && decodeCarAccount(info.data);
      if (!d.closeRide || !car || !car.tesoroMatch.equals(d.match)) return { done: true, sent };
      await send([closeRailcarCarIx(d.caller, { ...car, carNo: d.carNo })], "close-ride");
      continue;
    }
    switch (l.car.stage) {
      case "boarding":
        return { done: false, sent, waiting: "no-car" };
      case "departed": {
        if (d.now !== undefined && d.now >= l.car.refundAfter) {
          await send([refundCarIx(d.caller, l.car)], "refund");
          break;
        }
        if (!(await d.committed())) return { done: false, sent, waiting: "not-committed" };
        const [info] = await d.read.many([carPda(d.carNo)]);
        if (!info) return { done: false, sent, waiting: "no-car" };
        const car = decodeCarAccount(info.data);
        if (!car.revealed) await send([revealRideIx(d.caller, { ...car, carNo: d.carNo }, l.car.pages)], "reveal");
        else await send([finalizeIx(d.caller, { ...car, carNo: d.carNo }, l.car.pages)], "finalize");
        break;
      }
      case "settling":
      case "refunding": {
        if (!roomDone) {
          roomDone = true;
          for (const ix of await roomIxs(d.read, d.caller, l)) await send([ix], "room");
          break;
        }
        // A fee cut lands its Source's yield into checkpoint pages a chunk cannot create.
        const pages = await cutPageIxs(d.read, d.caller, sourcesOf(aheadOf(l.car, l.seats, l.lines, MAX_SEAT_CHUNK_STEPS)));
        if (pages.length) {
          await send(pages, "pages");
          break;
        }
        const plan = await planSeatChunk(d.core, d.read, d.caller, l, d.fits, { simulate: d.simulate && ((ix) => d.simulate!(ix)) });
        if (!plan) return { done: false, sent, waiting: "no-car" };
        if (plan.missing.length) return { done: false, sent, waiting: "missing-book" };
        await send([plan.ix], "chunk");
        break;
      }
      case "paid": {
        const ixs = await closeIxs(d.read, d.caller, l);
        if (!ixs.length) return { done: false, sent, waiting: "no-car" };
        const carClose = l.seats.filter((s) => s.seated).length === ixs.length - 1 ? ixs.pop()! : null;
        // A page's seat key vouches for its requests through its own seat: that seat closes last, in the car's close.
        const mark = d.mine && seatMarkPda(d.match, d.mine);
        const at = mark ? ixs.findIndex((ix) => ix.keys.some((k) => k.pubkey.equals(mark))) : -1;
        const own = carClose && at >= 0 ? ixs.splice(at, 1)[0] : null;
        for (const ix of ixs) {
          if (sent.length >= cap) return { done: false, sent, waiting: "cap" };
          await send([ix], "close-seat");
        }
        if (carClose) {
          if (sent.length >= cap) return { done: false, sent, waiting: "cap" };
          if (own && !(d.fitsTx?.([own, carClose]) ?? true)) {
            // too big together: the seat closes, and another rider's page or the keeper's sweep closes the car
            await send([own], "close-seat");
            return { done: false, sent, waiting: "car-close-left" };
          }
          await send(own ? [own, carClose] : [carClose], "close-car");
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
