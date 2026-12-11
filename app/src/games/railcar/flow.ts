/**
 * Railcar's client rules, pure: which car the Queue boards, when a car is due to leave, how often a page signals, and the
 * next step a Player's page takes from boarding to the last close. The hook (useRailcar) reads the chain and sends what
 * these say.
 */
import type { PublicKey } from "@solana/web3.js";
import { boardingEnds, joinPage, type CarView, type SeatPageView, type SeatView } from "../../lib/chain/many-seat";
import { COUNTDOWN_SECS, NO_SEAT, type RailcarConfigView, type TableView } from "./chain";

export type QueueChoice =
  | { kind: "join"; car: PublicKey; carNo: bigint; page: number }
  /** No car takes seats: open the next one (`departFirst`: a full car that has not left yet leaves in the same transaction). */
  | { kind: "open"; carNo: bigint; departFirst: { car: PublicKey; carNo: bigint } | null }
  /** The Player already has a seat in the boarding car. */
  | { kind: "seated"; car: PublicKey; carNo: bigint };

export interface QueueFacts {
  config: RailcarConfigView;
  /** The car `config.boardingMatch` names, with its pages (null before the first car or when it is gone). */
  boarding: { car: CarView; carNo: bigint; pages: SeatPageView[] } | null;
  now: number;
  /** The Player has a seat mark in the boarding car. */
  mine: boolean;
}

/** One Railcar Queue at 1 Gema: board the car that is boarding, or open the next one. */
export function queueChoice(f: QueueFacts): QueueChoice {
  const b = f.boarding;
  const open = b !== null && b.car.stage === "boarding" && f.now < boardingEnds(b.car);
  if (!open) return { kind: "open", carNo: f.config.nextCar, departFirst: null };
  if (f.mine) return { kind: "seated", car: b.car.address, carNo: b.carNo };
  if (b.car.seated >= b.car.maxSeats) return { kind: "open", carNo: f.config.nextCar, departFirst: { car: b.car.address, carNo: b.carNo } };
  return { kind: "join", car: b.car.address, carNo: b.carNo, page: joinPage(b.car, b.pages) };
}

/** `check_departure`'s rule (decision Q30): at once when full; else 30 s after the first time 5 boarded, with 5 or more aboard. */
export function departureDue(car: Pick<CarView, "stage" | "seated" | "maxSeats" | "minSeats" | "firstMinAt" | "deadlineAbs">, now: number): boolean {
  if (car.stage !== "boarding" || now >= boardingEnds(car)) return false;
  if (car.seated >= car.maxSeats) return true;
  return car.firstMinAt !== 0 && car.seated >= car.minSeats && now >= car.firstMinAt + COUNTDOWN_SECS;
}

/** The time the countdown ends (unix seconds), once 5 have boarded; null before. */
export const departsAt = (car: Pick<CarView, "firstMinAt">): number | null => (car.firstMinAt ? car.firstMinAt + COUNTDOWN_SECS : null);

/** Signals the car gets per second from every open page together (spec: about 5). */
export const SIGNALS_PER_SEC = 5;
/** A page never signals more often than this. */
export const MIN_SIGNAL_MS = 500;

/** How long a Player's page waits between signals: the aboard Players' pages together send about 5 a second. */
export const signalIntervalMs = (aboard: number): number => Math.max(MIN_SIGNAL_MS, Math.round((Math.max(1, aboard) * 1000) / SIGNALS_PER_SEC));

/** A gap is never shorter than this, nor longer than `MAX_GAP_FACTOR` times its mean. */
export const MIN_GAP_MS = 200;
export const MAX_GAP_FACTOR = 4;

/**
 * The wait to an aboard page's next tick: exponentially distributed with mean `meanMs` (`u` is a uniform draw in [0,1)), so the
 * page's ticks are a Poisson process. Privacy: a Brake is sent at once as an extra tick, and in a memoryless process one extra
 * event cannot be told from the process, so the tick stream never marks the press. The gap is clamped to
 * [MIN_GAP_MS, MAX_GAP_FACTOR x mean] so the tail never stalls a small car; the clamp makes the process near-Poisson, which is
 * enough (the mean moves by under 2 %).
 */
export const poissonGapMs = (meanMs: number, u: number = Math.random()): number =>
  Math.min(MAX_GAP_FACTOR * meanMs, Math.max(MIN_GAP_MS, -meanMs * Math.log(1 - Math.min(u, 0.999999))));

/**
 * A Player's page interval during the ride. Aboard pages carry the ~5 a second between them. A page whose Player is off is a
 * backup (in case aboard pages close): it waits as if every seat had a page open, so the backups add at most ~5 a second
 * however many have Jumped.
 */
export const pageIntervalMs = (o: { aboard: number; seated: number; mine: "aboard" | "off" }): number => signalIntervalMs(o.mine === "aboard" ? o.aboard : o.seated);

export type RideStep =
  | { kind: "wait" }
  /** Boarding: the departure time came (or the car is full); send `check_departure`. */
  | { kind: "depart" }
  /** The Table's previous car is over but core has not frozen it: `finalize` that car first. */
  | { kind: "finalize-previous"; carNo: bigint }
  /** The car left a day ago and nobody settled it: core's refund (the finisher, then `skip_car`), whatever its Table shows. */
  | { kind: "refund" }
  | { kind: "start-ride" }
  /** The ride (or the draw) runs: keep signalling. */
  | { kind: "signal" }
  /** The ride is over on the rollup but base has not got it: commit the Table again. */
  | { kind: "commit" }
  | { kind: "finalize" }
  /** Core is refunding the car: one refund per page of seats. */
  | { kind: "refund-pages" }
  /** The car is Closed: its marks, pages and the car close, rent back to their payers. */
  | { kind: "close" }
  | { kind: "done" };

/** table_kit's commit timing (crates/table_kit/src/commit.rs): the first repeat waits 120 s, and core takes over after a day. */
export const COMMIT_RETRY_SECS = 120;
export const COMMIT_WINDOW_SECS = 24 * 60 * 60;

/**
 * May `commit_table` be sent now? The program takes it when the result is owed (the Sponsor could not pay the first commit), or as
 * a repeat once its wait since the last commit has passed and the result is younger than the window; anything else answers
 * `CommitNotDue`. The wait doubles with each repeat, so a repeat sent at the first wait may still be refused, but never sooner.
 */
export const commitDue = (t: Pick<TableView, "dirty" | "commitAt" | "overAt">, now: number): boolean =>
  t.dirty || (now >= t.commitAt + COMMIT_RETRY_SECS && now < t.overAt + COMMIT_WINDOW_SECS);

/**
 * Railcar's `TABLE_REUSE_AFTER_SECS`, for a legacy Table that never recorded its car's deadline: core keeps a settlement
 * receipt 14 days (`RECEIPT_KEEP_SECS`) from a settlement that comes after the ride's end, less core's one-hour Match margin.
 */
export const TABLE_REUSE_AFTER_SECS = 14 * 86_400 - 3_600;

/**
 * Is the Table done with the car it holds, as `start_ride` judges it for the car `next` (ours): idle, or over with core's
 * receipt for that car, or over with `next` departed (base time) at or after that car's core deadline, from which core refuses
 * to settle it. A legacy Table (no deadline recorded) needs `next` departed `TABLE_REUSE_AFTER_SECS` after the ride's end.
 */
export const previousDone = (t: Pick<TableView, "phase" | "overAt" | "deadlineAbs">, receipt: boolean, next: Pick<CarView, "departedAt">): boolean =>
  t.phase === "idle" || receipt || (t.deadlineAbs > 0 ? next.departedAt >= t.deadlineAbs : t.overAt > 0 && next.departedAt >= t.overAt + TABLE_REUSE_AFTER_SECS);

export interface RideFacts {
  /** The Player's car: its number and its Table. */
  mine: { carNo: bigint; table: number };
  /** The car's core Match (null once closed). */
  core: CarView | null;
  /** The Table as the rollup has it (null when unreadable). */
  rollup: TableView | null;
  /** The Table's committed copy on base (null when unread). */
  base: TableView | null;
  /** Core's receipt for the car the Table holds now exists (`previousDone` weighs it with the Table's age). */
  previousReceipt: boolean;
  now: number;
}

/**
 * Railcar's `start_ride` refuses a car this close to its refund time (`START_CUTOFF_MARGIN_SECS` in the program: the ride
 * cap and 10 minutes): a ride that started could not settle before core refunds the car.
 */
export const START_CUTOFF_MARGIN_SECS = 10 * 60 + 10 * 60;

/** A departed car too close to its refund time to start a ride: it waits for core's refund. */
export const startPastCutoff = (core: Pick<CarView, "refundAfter">, now: number): boolean => now + START_CUTOFF_MARGIN_SECS >= core.refundAfter;

/** The next step a page takes for its car, from boarding to the last close. */
export function nextRideStep(f: RideFacts): RideStep {
  const core = f.core;
  if (!core) return { kind: "done" };
  if (core.stage === "closed") return { kind: "close" };
  if (core.stage === "boarding") return departureDue(core, f.now) ? { kind: "depart" } : { kind: "wait" };
  if (core.stage === "refunding") return { kind: "refund-pages" };
  if (core.stage === "departed" && f.now >= core.refundAfter) return { kind: "refund" };
  const t = f.rollup;
  if (!t) return { kind: "wait" };
  if (t.carNo === f.mine.carNo && t.phase !== "idle") {
    if (t.phase === "over") return f.base && f.base.carNo === f.mine.carNo && f.base.phase === "over" ? { kind: "finalize" } : commitDue(t, f.now) ? { kind: "commit" } : { kind: "wait" };
    return { kind: "signal" };
  }
  if (t.nextCar !== f.mine.carNo) return { kind: "wait" };
  // A start the program would refuse is not sent: the car waits for core's refund (the step above, from `refundAfter`).
  if (startPastCutoff(core, f.now)) return { kind: "wait" };
  if (t.phase === "idle") return { kind: "start-ride" };
  if (t.phase === "over") return previousDone(t, f.previousReceipt, core) ? { kind: "start-ride" } : { kind: "finalize-previous", carNo: t.carNo };
  return { kind: "wait" };
}

/** The Players a ride's result serves send its finish (finalize, refunds, closes): a place (its TXP), or a full refund. */
export function mayFinish(t: TableView, me: PublicKey): boolean {
  const s = t.seats.find((x) => x.account.equals(me));
  if (!s) return false;
  if (t.outcome === "refund") return true;
  return t.places.some((p) => p !== NO_SEAT && p === s.tableSeat);
}

/** How long after the wall a Spectator still sees the ride's Result. */
export const RESULT_LINGER_SECS = 60;

/**
 * The ride a Spectator watches (anyone not in a car of their own): the newest car riding or waiting for its draw, or one
 * whose wall came less than a minute ago (its Result). Null when none: the page shows the boarding car.
 */
export function watchedRide(tables: TableView[], now: number): TableView | null {
  const shown = tables.filter((t) => t.phase === "riding" || t.phase === "drawing" || (t.phase === "over" && now - t.overAt < RESULT_LINGER_SECS));
  return shown.reduce<TableView | null>((best, t) => (!best || t.carNo > best.carNo ? t : best), null);
}

/**
 * A page remembers the car its Player boarded (so the Result stays after the seat closes). The memory is gone, and must never
 * hide the car now boarding, when that car no longer exists or is closed, or is still boarding and the Player holds no seat in
 * it (stepped off, refunded and closed, or boarded from another device and left). A car in any later stage stays: it is the
 * Player's ride, refunding or closed, whose Result they still see.
 */
export function rememberedCarGone(core: CarView | null, seats: SeatView[], me: PublicKey | null): boolean {
  if (!core) return true;
  if (core.stage === "boarding") return !me || !seats.some((s) => s.seated && s.player.equals(me));
  return false;
}

/** A Jump tapped as the car leaves waits this long for its ride to start on the Table. */
export const JUMP_WAIT_MS = 10_000;
export const JUMP_NOT_STARTED = "The ride has not started yet. Jump again once the car moves.";

export interface JumpSeatFacts {
  carNo: bigint;
  me: PublicKey;
  /** The rollup Table the page read last. */
  table: TableView | null;
  /** Reads the Table again. */
  reread: () => Promise<TableView | null>;
  waitMs: number;
  pollMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/**
 * The Table seat a Player's Jump names, read only from a Table riding this car. Between the departure and the start of its
 * ride the Table still holds the previous car, whose seats are other riders' seats in this one: a Jump naming the Player's
 * old seat lands once the ride starts and core refuses it as another Player's (6014 NotAPlayer, car 18, ticket 40). A Jump
 * tapped then waits for the ride, reading the Table every `pollMs`, and throws after `waitMs`. Null when this car's ride is
 * over or holds no seat of the Player's: nothing to send.
 */
export async function seatToJump(f: JumpSeatFacts): Promise<number | null> {
  const until = f.now() + f.waitMs;
  for (let t = f.table; ; t = await f.reread()) {
    if (t && t.carNo === f.carNo && t.phase === "riding") return t.seats.find((x) => x.account.equals(f.me))?.tableSeat ?? null;
    if (t && t.carNo === f.carNo && t.phase === "over") return null;
    if (f.now() >= until) throw new Error(JUMP_NOT_STARTED);
    await f.sleep(f.pollMs);
  }
}

/** A waiting Jump looks at the Table the page holds this often (a memory read: the websocket keeps it fresh). */
export const JUMP_POLL_MS = 50;

export interface JumpFacts {
  carNo: bigint;
  me: PublicKey;
  /** The rollup Table as the page holds it now (its websocket feed), or null when it holds none fresh. No request. */
  held: () => TableView | null;
  /** One read of the rollup Table, for when the page holds none fresh. */
  read: () => Promise<TableView | null>;
  /** A recent rollup blockhash the page already holds (the ride ticker's), or null. */
  heldHash: () => string | null;
  fetchHash: () => Promise<string>;
  /** Signs and sends the Jump from `tableSeat` under `blockhash`. */
  send: (tableSeat: number, blockhash: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/**
 * Sends the Player's Jump. Jumps are ranked by when they land, so nothing the page does stands between the tap and the send
 * (ticket 41): the seat comes from the Table the websocket pushed, and the hash from the ride ticker, which keeps a fresh one.
 * A page without one fetches it at the tap, while the Jump waits for the ride if the car has not started yet, so the wait never
 * adds a round trip. A waiting Jump looks at the pushed Table every `JUMP_POLL_MS` and reads the rollup Table itself only
 * when the page holds none fresh: never the page's full read of the chain, which takes several base round trips (car 19's
 * early Jump went out 3.4 s after the ride started that way). Null when there is nothing to send (`seatToJump`).
 */
export async function sendJump(f: JumpFacts): Promise<string | null> {
  const held = f.heldHash();
  const hash = held ? Promise.resolve(held) : f.fetchHash();
  // a wait that gives up throws before the hash is used
  hash.catch(() => undefined);
  const seat = await seatToJump({
    carNo: f.carNo,
    me: f.me,
    table: f.held() ?? (await f.read()),
    reread: async () => f.held() ?? (await f.read()),
    waitMs: JUMP_WAIT_MS,
    pollMs: JUMP_POLL_MS,
    sleep: f.sleep,
    now: f.now,
  });
  if (seat === null) return null;
  return f.send(seat, f.heldHash() ?? (await hash));
}

/**
 * The page's snapshot with a Table its websocket pushed, when that is the Table of the car shown and holds that car: a Tell,
 * a Jump or the wall shows when it is pushed, not at the page's next full read of the chain (car 19's phone showed the first
 * Glow 1.7 s late). Null when the push says nothing about the car shown.
 */
export function withPushedTable<S extends { car: { carNo: bigint; table: number } | null; rollup: TableView | null }>(s: S | null, table: number, view: TableView): S | null {
  if (!s?.car || s.car.table !== table || view.carNo !== s.car.carNo) return null;
  return { ...s, rollup: view };
}

/**
 * The page closes its car once the ride is paid, and a closed car's accounts are gone: the next read forgets it and shows the
 * car boarding next (or none). A finished car (departed or refunding) keeps its last snapshot on screen for the Result's linger,
 * until a read shows that same car again or a car the Player holds a seat in (Play again). A car still boarding is never held.
 * `goneSince` is when the held car was first replaced on screen (ms).
 */
export function heldResult<S extends { car: { match: PublicKey } | null; loaded: { car: { stage: string } } | null; mine: boolean }>(
  prev: S | null,
  next: S,
  goneSince: number | null,
  nowMs: number,
): { snap: S; goneSince: number | null } {
  const finished = !!prev?.car && !!prev.loaded && prev.loaded.car.stage !== "boarding";
  // A read of the same car counts only while core still has it: once the page closed it, its Railcar account names a Match that is gone.
  const sameCar = !!prev?.car && !!next.car && !!next.loaded && next.car.match.equals(prev.car.match);
  if (!finished || sameCar || next.mine) return { snap: next, goneSince: null };
  const since = goneSince ?? nowMs;
  return nowMs - since < RESULT_LINGER_SECS * 1000 ? { snap: prev!, goneSince: since } : { snap: next, goneSince: null };
}
