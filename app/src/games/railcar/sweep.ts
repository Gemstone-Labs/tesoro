/**
 * The keeper safety sweep's Railcar half, as one function the keeper sends through and the LiteSVM rides drive: for a car
 * whose pages are all gone, the steps a page would have taken (`nextRideStep`), plus what only a late sender weighs: core's
 * refund once the car's refund time has passed, a ride still inside its time, a commit on its way, and a car still
 * Boarding when core's boarding has ended (nobody can join or depart it any more: core's refund, then every seat is paid back
 * page by page and the car closes). The finish goes through `finishRide`, as a page's does. Reads only; `send` sends.
 */
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { receiptPda as settledPda } from "../../lib/chain/core/pdas";
import { boardingEnds, decodeCar, isOldGenerationMatch, type CarView } from "../../lib/chain/many-seat";
import type { Reader } from "../../lib/chain/tx-fit";
import { carPda, checkDepartureIx, closeRailcarCarIx, commitTableIx, configPda, decodeCarAccount, decodeConfig, decodeTable, signalIx, skipCarIx, startRideIx, tablePda, type CarAccountView, type TableView } from "./chain";
import { finishRide } from "./finish";
import { nextRideStep, startPastCutoff, type RideStep } from "./flow";

/** The longest a ride runs once its draw is in (the 10-minute cap with Brakes). */
export const RIDE_CAP_SECS = 10 * 60;
/** `table_kit::COMMIT_RETRY_SECS`: a commit may be repeated this long after the last. */
export const COMMIT_RETRY_SECS = 120;

export type SweepRideAction =
  | { send: "depart" | "start-ride" | "commit" | "finish" }
  /** `signal`; `untilOver`: a signal that leaves the Table short of over found nothing due yet (not a try). */
  | { send: "signal"; untilOver: boolean }
  | { wait: string };

/** What the sweep weighs on top of a page's step. Pure. */
export function sweepRideAction(step: RideStep, f: { core: CarView; rollup: TableView | null; now: number }): SweepRideAction {
  if (f.core.stage === "boarding" && f.now >= boardingEnds(f.core)) return { send: "finish" };
  // From the refund time on anyone may refund a car core holds no result for, whatever its ride is doing (finishRide).
  if (f.core.stage === "departed" && f.now >= f.core.refundAfter) return { send: "finish" };
  switch (step.kind) {
    case "depart":
      return { send: step.kind };
    case "start-ride":
      return startPastCutoff(f.core, f.now) ? { wait: "the car is too close to its refund time to start a ride" } : { send: step.kind };
    case "finalize":
    case "refund":
    case "refund-pages":
    case "close":
      return { send: "finish" };
    case "signal": {
      const t = f.rollup;
      const pastCap = !!t && t.phase === "riding" && f.now >= t.rideTs + RIDE_CAP_SECS;
      return { send: "signal", untilOver: !pastCap };
    }
    case "commit": {
      const t = f.rollup;
      return t && (t.dirty || f.now >= t.commitAt + COMMIT_RETRY_SECS) ? { send: "commit" } : { wait: "the commit is on its way to base" };
    }
    case "finalize-previous":
      return { wait: "the Table's previous car is finished first" };
    case "wait":
      return { wait: "nothing a page would send yet" };
    default:
      return { wait: `the finisher's step (${step.kind})` };
  }
}

// ---- reading a car's ride ------------------------------------------------------------------------------------------

/** A core car's ride: its Railcar car number and Table, the Car account (null once closed) and the Table on both layers. */
export interface CarRide {
  carNo: bigint;
  table: number;
  car: CarAccountView | null;
  rollup: TableView | null;
  base: TableView | null;
  /** Core's receipt for the car the Table holds exists (false for an idle Table). */
  previousReceipt: boolean;
}

const one = async (read: Reader, key: PublicKey) => (await read.many([key]))[0];

/** A base reader that can also find Railcar's Car for a core Match in one query (the keeper's program scan). */
export interface CarReader extends Reader {
  carByMatch?(match: PublicKey): Promise<{ carNo: bigint; data: Uint8Array } | null>;
  /** Every open Car (the keeper's program scan; a handful at any time). */
  openCars?(): Promise<{ carNo: bigint; data: Uint8Array }[]>;
}

/**
 * The Car opened for core car `match`, whatever Table it is on: the reader's own lookup when it has one, else every car
 * opened so far read from the newest down (100 a query), with no cutoff: a car's Car outlives its Table's interest in it.
 */
export async function carByMatch(base: CarReader, nextCar: bigint, match: PublicKey): Promise<{ carNo: bigint; car: CarAccountView } | null> {
  if (base.carByMatch) {
    const found = await base.carByMatch(match);
    return found && { carNo: found.carNo, car: decodeCarAccount(found.data) };
  }
  for (let top = nextCar; top > 0n; top -= 100n) {
    const nos = Array.from({ length: Number(top < 100n ? top : 100n) }, (_, k) => top - 1n - BigInt(k));
    const infos = await base.many(nos.map(carPda));
    for (const [k, info] of infos.entries()) {
      const car = info ? decodeCarAccount(info.data) : null;
      if (car?.tesoroMatch.equals(match)) return { carNo: nos[k], car };
    }
  }
  return null;
}

/**
 * Finds the ride of core car `match`: Railcar's boarding car, the car a Table rides now, a Table's next car, or (its Table
 * having moved on to a later car) the Car opened for it (`carByMatch`). Null when no Table has it and no Car names it.
 */
export async function findCarRide(base: CarReader, rollup: Reader, match: PublicKey): Promise<CarRide | null> {
  const cfgInfo = await one(base, configPda());
  if (!cfgInfo) return null;
  const cfg = decodeConfig(cfgInfo.data);
  const keys = Array.from({ length: cfg.tables }, (_, i) => tablePda(i));
  const [live, onBase] = await Promise.all([rollup.many(keys), base.many(keys)]);
  const tables = live.map((x) => (x ? decodeTable(x.data) : null));
  const bases = onBase.map((x) => (x ? decodeTable(x.data) : null));
  const receiptOf = async (t: TableView | null) => !!t && t.phase !== "idle" && !!(await one(base, settledPda(t.tesoroMatch)));
  const rideAt = async (carNo: bigint, i: number, car: CarAccountView | null): Promise<CarRide> => ({ carNo, table: i, car, rollup: tables[i], base: bases[i], previousReceipt: await receiptOf(tables[i]) });
  const carAt = async (carNo: bigint) => {
    const info = await one(base, carPda(carNo));
    return info ? decodeCarAccount(info.data) : null;
  };
  if (cfg.boardingMatch.equals(match) && cfg.nextCar > 0n) {
    const carNo = cfg.nextCar - 1n;
    return rideAt(carNo, Number(carNo % BigInt(cfg.tables)), await carAt(carNo));
  }
  for (const [i, t] of tables.entries()) if (t && t.phase !== "idle" && t.tesoroMatch.equals(match)) return rideAt(t.carNo, i, await carAt(t.carNo));
  for (const [i, t] of tables.entries()) {
    if (!t) continue;
    const car = await carAt(t.nextCar);
    if (car?.tesoroMatch.equals(match)) return rideAt(t.nextCar, i, car);
  }
  const found = await carByMatch(base, cfg.nextCar, match);
  return found ? rideAt(found.carNo, Number(found.carNo % BigInt(cfg.tables)), found.car) : null;
}

export interface Reconciled {
  /** Cars closed (core froze or closed them before they rode, or their Table moved on without a close). */
  closed: bigint[];
  /** Cars their Table passed over. */
  skipped: bigint[];
  /** Cars whose close failed (left for the next pass; their Table waits). */
  failed: bigint[];
}

/** Every open Car: the reader's own list when it has one, else every car number below `nextCar` read 100 a query. */
async function openCars(base: CarReader, nextCar: bigint): Promise<{ carNo: bigint; car: CarAccountView }[]> {
  if (base.openCars) return (await base.openCars()).map((c) => ({ carNo: c.carNo, car: decodeCarAccount(c.data) }));
  const out: { carNo: bigint; car: CarAccountView }[] = [];
  for (let top = nextCar; top > 0n; top -= 100n) {
    const nos = Array.from({ length: Number(top < 100n ? top : 100n) }, (_, k) => top - 1n - BigInt(k));
    const infos = await base.many(nos.map(carPda));
    for (const [k, info] of infos.entries()) if (info) out.push({ carNo: nos[k], car: decodeCarAccount(info.data) });
  }
  return out;
}

/**
 * Each Table's next car and the open Cars, judged on their own (not from an open core Match, which a page may have refunded
 * and closed; a page never sends `close_car`, no seat key can vouch for it). Per Table: a next car whose core car is gone,
 * frozen or closed has its Car closed (its rent back to whoever opened it) and read back, then the Table passes it over; a
 * Car the scan did not list is read by its address first. A next car whose Match the core before paid entry left behind
 * (nothing will ever settle or close it) is closed and passed over the same way. A failed or unconfirmed close, or a failed skip, goes to `failed`
 * and the other Tables still run; the next pass tries again. A car still boarding, departed and waiting, or not opened is
 * left alone. Last, open Cars no Table waits for any more (passed over already) close once core is done with them.
 */
export async function reconcileTables(e: Pick<SweepEnv, "base" | "rollup" | "caller" | "send">): Promise<Reconciled> {
  const r: Reconciled = { closed: [], skipped: [], failed: [] };
  const cfgInfo = await one(e.base, configPda());
  if (!cfgInfo) return r;
  const cfg = decodeConfig(cfgInfo.data);
  const cars = new Map((await openCars(e.base, cfg.nextCar)).map((c) => [c.carNo, c.car]));
  /** Core's car is gone, frozen or closed, or belongs to the core before paid entry: the Car may close. */
  const done = async (car: CarAccountView) => {
    const [match, receipt] = await e.base.many([car.tesoroMatch, settledPda(car.tesoroMatch)]);
    return !match || !!receipt || isOldGenerationMatch(car.tesoroMatch, match);
  };
  /** Closes the Car and reads it back; false when it is still there (the send failed or has not landed). */
  const close = async (carNo: bigint, car: CarAccountView) => {
    try {
      await e.send({ layer: "base", what: `close_car ${carNo} (core refunded, settled or closed it; its rent goes back)`, ixs: [closeRailcarCarIx(e.caller, { ...car, carNo })], units: 200_000 });
    } catch {
      return false;
    }
    return !(await one(e.base, carPda(carNo)));
  };
  const tables = (await e.rollup.many(Array.from({ length: cfg.tables }, (_, i) => tablePda(i)))).map((x) => (x ? decodeTable(x.data) : null));
  const seen = new Set<bigint>();
  for (const [i, t] of tables.entries()) {
    if (!t || t.nextCar >= cfg.nextCar) continue;
    const no = t.nextCar;
    seen.add(no);
    // Reads included: a Table whose car cannot be read or moved goes to `failed`, and the next Table still runs.
    try {
      // The scan may lag base: a Car it did not list is read by its address before it counts as closed.
      const car = cars.get(no) ?? (await one(e.base, carPda(no)).then((info) => (info ? decodeCarAccount(info.data) : null)));
      if (car) {
        if (!(await done(car))) continue;
        if (!(await close(no, car))) {
          r.failed.push(no);
          continue;
        }
        r.closed.push(no);
      }
      await e.send({ layer: "rollup", what: `skip_car ${no} (core refunded or closed it before it rode; its Table waited for it)`, ixs: [skipCarIx(e.caller, i, no, car?.tesoroMatch ?? PublicKey.default)], units: 200_000 });
      r.skipped.push(no);
    } catch {
      r.failed.push(no);
    }
  }
  // Cars no Table waits for any more (passed over already): closed once core is done with them.
  for (const [no, car] of cars) {
    if (seen.has(no)) continue;
    try {
      if (!(await done(car))) continue;
      if (await close(no, car)) r.closed.push(no);
      else r.failed.push(no);
    } catch {
      r.failed.push(no);
    }
  }
  return r;
}

// ---- the sweep's step ----------------------------------------------------------------------------------------------

/** One transaction the sweep sends: on base or on the rollup (the Table), with the compute it asks for. */
export interface SweepSend {
  layer: "base" | "rollup";
  what: string;
  ixs: TransactionInstruction[];
  units: number;
}

export interface SweepEnv {
  base: CarReader;
  /** The rollup the Tables live on (the TEE). */
  rollup: Reader;
  /** Calls and pays every step: the keeper's key. */
  caller: PublicKey;
  match: PublicKey;
  /** Unix seconds. */
  now: number;
  /** Whether these instructions fit one transaction as `send` compiles it. */
  fitsTx(ixs: TransactionInstruction[]): boolean;
  /** Sends and waits for confirmation; throws when it fails. */
  send(s: SweepSend): Promise<void>;
}

export type SweepResult = { sent: string[] } | { wait: string };

/** The steps a car whose pages are gone needs now, sent through `env.send`; `wait` when nothing is due yet. */
export async function rideSweepStep(e: SweepEnv): Promise<SweepResult> {
  const info = await one(e.base, e.match);
  if (!info || isOldGenerationMatch(e.match, info)) return { sent: [] };
  const core = decodeCar(e.match, info.data);
  const sent: string[] = [];
  const send = async (s: SweepSend) => {
    await e.send(s);
    sent.push(s.what);
  };
  const ride = await findCarRide(e.base, e.rollup, e.match);
  const page = ride ? nextRideStep({ mine: { carNo: ride.carNo, table: ride.table }, core, rollup: ride.rollup, base: ride.base, previousReceipt: ride.previousReceipt, now: e.now }) : ({ kind: "wait" } as const);
  const action = sweepRideAction(page, { core, rollup: ride?.rollup ?? null, now: e.now });
  if ("wait" in action) return action;
  switch (action.send) {
    case "finish":
      return finishCar(e, ride?.carNo ?? null);
    case "depart":
      await send({ layer: "base", what: "check_departure (the car held its minimum and never left)", ixs: [checkDepartureIx(ride!.carNo, e.match)], units: 200_000 });
      return { sent };
    case "start-ride": {
      if (!ride?.car) throw new Error("the car's Railcar account is gone");
      const previous = ride.rollup && ride.rollup.phase !== "idle" ? ride.rollup.tesoroMatch : null;
      await send({ layer: "rollup", what: "start_ride (the car left and nobody started its ride)", ixs: [startRideIx(e.caller, ride.car, core.pages, previous)], units: 1_000_000 });
      return { sent };
    }
    case "signal": {
      await send({ layer: "rollup", what: "signal (apply the ride's Impact)", ixs: [signalIx(e.caller, ride!.table)], units: 1_000_000 });
      if (!action.untilOver) return { sent };
      const after = await one(e.rollup, tablePda(ride!.table));
      return after && decodeTable(after.data).phase !== "over" ? { wait: "the ride has not reached its Impact yet" } : { sent };
    }
    case "commit":
      await send({ layer: "rollup", what: "commit_table (the result has not reached base)", ixs: [commitTableIx(e.caller, ride!.table)], units: 1_000_000 });
      return { sent };
  }
}

/** The finisher's environment without a rollup: what core's refunds, seat payouts and closes are sent with. */
export type BaseSweepEnv = Omit<SweepEnv, "rollup">;

/** The Railcar car number of core car `match`, from base alone: the boarding car, else the Car that names it. */
export async function carNoOnBase(base: CarReader, match: PublicKey): Promise<bigint | null> {
  const cfgInfo = await one(base, configPda());
  if (!cfgInfo) return null;
  const cfg = decodeConfig(cfgInfo.data);
  if (cfg.boardingMatch.equals(match) && cfg.nextCar > 0n) return cfg.nextCar - 1n;
  return (await carByMatch(base, cfg.nextCar, match))?.carNo ?? null;
}

/**
 * Finishes a car with the page's finisher (reveal, finalize or core's refund, the refund pages, the closes) and Railcar's Car
 * after a core refund. A Railcar car core refunded before it rode then frees its Table (`skip_car`).
 */
export async function finishCar(e: SweepEnv, carNo: bigint | null): Promise<SweepResult> {
  const { result, no } = await finishOnBase(e, carNo);
  if ("wait" in result || no === null) return result;
  await skipIfPassedOver(e, no, async (x) => {
    await e.send(x);
    result.sent.push(x.what);
  });
  return result;
}

/**
 * `finishCar` without its Table: every step is read from base and sent to base, so core's refund, each page's refund and
 * the closes go out whatever the rollup does. The Table that still waits for the car is passed over by `reconcileTables`.
 */
export const finishCarOnBase = async (e: BaseSweepEnv, carNo: bigint | null): Promise<SweepResult> => (await finishOnBase(e, carNo)).result;

async function finishOnBase(e: BaseSweepEnv, carNo: bigint | null): Promise<{ result: SweepResult; no: bigint | null }> {
  const no = carNo ?? (await carNoOnBase(e.base, e.match));
  const sent: string[] = [];
  const result = await finishRide({
    read: e.base,
    caller: e.caller,
    carNo: no ?? 0n,
    match: e.match,
    committed: () => committedTable(e, no),
    fitsTx: e.fitsTx,
    now: e.now,
    closeRide: no !== null,
    opensAlone: true,
    send: async (ixs, step) => {
      await e.send({ layer: "base", what: step, ixs, units: 400_000 });
      sent.push(step);
    },
    maxSends: 200,
  });
  if (result.waiting === "tournament") return { result: { wait: "the Tournaments it opened are not read back yet" }, no };
  if (!result.done && result.waiting !== "cap") throw new Error(`stalled: ${result.waiting} after ${result.sent.join(", ") || "nothing"}`);
  return { result: { sent }, no };
}

/** The Table still waits for a car core refunded or closed before it rode: it passes the car over. */
async function skipIfPassedOver(e: SweepEnv, carNo: bigint, send: (s: SweepSend) => Promise<void>): Promise<void> {
  const [cfgInfo] = await e.base.many([configPda()]);
  if (!cfgInfo) return;
  const table = Number(carNo % BigInt(decodeConfig(cfgInfo.data).tables));
  const [t] = await e.rollup.many([tablePda(table)]);
  const view = t && decodeTable(t.data);
  if (!view || view.nextCar !== carNo || (view.phase !== "idle" && view.tesoroMatch.equals(e.match))) return;
  const [car, receipt] = await e.base.many([e.match, settledPda(e.match)]);
  if (car && !receipt) return;
  await send({ layer: "rollup", what: "skip_car (core refunded or closed the car before it rode)", ixs: [skipCarIx(e.caller, table, carNo, e.match)], units: 200_000 });
}

/** The Table as base holds it when it is car `carNo`'s finished ride; null otherwise. */
async function committedTable(e: Pick<SweepEnv, "base">, carNo: bigint | null): Promise<TableView | null> {
  if (carNo === null) return null;
  const [cfgInfo] = await e.base.many([configPda()]);
  if (!cfgInfo) return null;
  const [t] = await e.base.many([tablePda(Number(carNo % BigInt(decodeConfig(cfgInfo.data).tables)))]);
  const view = t && decodeTable(t.data);
  return view && view.carNo === carNo && view.phase === "over" ? view : null;
}
