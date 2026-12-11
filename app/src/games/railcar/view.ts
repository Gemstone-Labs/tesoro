/**
 * What the one Railcar screen shows, pure: Boarding, then the Ride in place, then the Result. Built from the car's core
 * Match, its seats and the public Table; never from anything a Brake would show (no speed, distance or live refund %).
 */
import type { CarView, SeatView } from "../../lib/chain/many-seat";
import { ENTRY_GEMAS, NO_SEAT, type TableView } from "./chain";
import { NO_TELLS, type Tells } from "./tell-state";
import { railcarTxp } from "../../lib/tournament/rules";
import { departsAt } from "./flow";
import { PLACE_WORDS } from "./words";

export interface Rider {
  /** The Player's core Account (base58). */
  account: string;
  /** Seat number shown to Players (core seat index + 1). */
  seat: number;
  me: boolean;
  /** A simulated Practice rider's name; real Players show their own name from their Account. */
  name?: string;
}

/** The TXP each of the three places earns in a car of `seats` aboard at the 1-Gema entry (first place first); empty when it does not fit. */
export const placesTxp = (seats: number, placed = 3): bigint[] => railcarTxp(seats, BigInt(ENTRY_GEMAS), placed) ?? [];

export interface ResultRow extends Rider {
  kind: "place" | "early" | "aboard" | "refund";
  /** 1, 2 or 3 for a place (1 = last off). */
  place?: number;
  /** Ride ms of the Jump (none for a Player aboard at Impact). */
  jumpMs?: number;
  /** TXP the seat earned: its place's share (0 for an early Jump, aboard at Impact or a refund). */
  txp: bigint;
}

export type RailcarView =
  | {
      phase: "boarding";
      seated: number;
      maxSeats: number;
      minSeats: number;
      /** Whole seconds to the fixed departure time; null until 5 boarded. */
      leavesInSec: number | null;
      riders: Rider[];
      /** My seat number, null when not aboard. */
      mySeat: number | null;
      entry: bigint;
      /** What the three places would earn for the car as it stands (at least the 5 that must board), first place first. */
      txp: bigint[];
    }
  | {
      phase: "ride";
      /** Real ms since the ride clock started (0 until the draw arrives). */
      clockMs: number;
      /** The Tells shown so far. */
      tells: Tells;
      aboard: Rider[];
      jumped: Rider[];
      /** The TXP the last three off share, first place first: 50 per Gema aboard, fixed when the car left. */
      txp: bigint[];
      /** Entries dropped on the pile so far: one per Player who Jumped. */
      pile: number;
      entry: bigint;
      /**
       * Null for a spectator. After my Jump, `after` is how many have Jumped after me so far: under three I hold a place
       * (place `after + 1`), from three on I earn nothing.
       */
      me: { aboard: true } | { aboard: false; jumpMs: number; after: number } | null;
      /** The car left but its ride has not started in time: every entry refunds from `refundAt` (unix secs, core's). */
      delayed: { refundAt: number; refundOpen: boolean } | null;
    }
  | {
      phase: "result";
      rows: ResultRow[];
      entry: bigint;
      seated: number;
      /** Ride ms when the bomb went off (the end of the ride). */
      wallMs: number;
      jumps: { account: string; ms: number; me: boolean }[];
      mine: { headline: string; txp: bigint } | null;
            outcome: "placed" | "refund";
    };

/** The Boarding screen before any car is read (or none is boarding): empty, at the one Railcar entry. */
export const NO_CAR: RailcarView = { phase: "boarding", seated: 0, maxSeats: 100, minSeats: 5, leavesInSec: null, riders: [], mySeat: null, entry: BigInt(ENTRY_GEMAS), txp: placesTxp(5) };

export interface RailcarFacts {
  /** My core Account (base58), null signed out. */
  me: string | null;
  core: CarView | null;
  /** Every seat of the car (empty ones too). */
  seats: SeatView[];
  /** The Table while it holds this car (null before the ride starts on it). */
  table: TableView | null;
  nowMs: number;
  /** Ride ms of my own Brake, when I pressed it (only my page knows). */
  myBrakeMs?: number | null;
}

/** The draw has 90 s to land after the car leaves (Railcar's DRAW_WINDOW_SECS); past this with no ride, the car is Delayed. */
export const DELAYED_AFTER_SECS = 120;

function delayedOf(core: CarView | null, t: TableView | null, nowMs: number): { refundAt: number; refundOpen: boolean } | null {
  if (!core || core.stage !== "departed" || !core.departedAt || t?.phase === "riding") return null;
  const now = nowMs / 1000;
  if (now < core.departedAt + DELAYED_AFTER_SECS) return null;
  return { refundAt: core.refundAfter, refundOpen: now >= core.refundAfter };
}

export function railcarView(f: RailcarFacts): RailcarView {
  const core = f.core;
  const entry = core ? core.entry / 1_000_000n : (f.table?.entry ?? BigInt(ENTRY_GEMAS));
  const t = f.table;
  if (!t && core?.stage === "boarding") {
    const riders = f.seats.filter((s) => s.seated).map((s) => ({ account: s.player.toBase58(), seat: s.index + 1, me: s.player.toBase58() === f.me }));
    const at = departsAt(core);
    return {
      phase: "boarding",
      seated: core.seated,
      maxSeats: core.maxSeats,
      minSeats: core.minSeats,
      leavesInSec: at === null ? null : Math.max(0, Math.ceil(at - f.nowMs / 1000)),
      riders,
      mySeat: riders.find((r) => r.me)?.seat ?? null,
      entry,
      txp: placesTxp(Math.max(core.seated, core.minSeats)),
    };
  }
  if (t && t.phase === "over" && t.outcome !== "none") return resultOf(t, f.me);
  const seated = t?.seats.length ? t.seats.map((s) => ({ s, rider: { account: s.account.toBase58(), seat: s.seat + 1, me: s.account.toBase58() === f.me } })) : f.seats.filter((s) => s.seated).map((s) => ({ s: { order: 0, jumpMs: 0 }, rider: { account: s.player.toBase58(), seat: s.index + 1, me: s.player.toBase58() === f.me } }));
  const mine = seated.find((x) => x.rider.me);
  const n = t?.seated || core?.seated || seated.length;
  const jumped = seated.filter((x) => x.s.order !== 0);
  const after = (order: number) => jumped.filter((x) => x.s.order > order).length;
  return {
    phase: "ride",
    clockMs: t && t.phase === "riding" ? Math.max(0, f.nowMs - t.rideTs * 1000) : 0,
    tells: t?.tells ?? NO_TELLS,
    aboard: seated.filter((x) => x.s.order === 0).map((x) => x.rider),
    jumped: jumped.map((x) => x.rider),
    txp: placesTxp(n),
    pile: jumped.length,
    entry,
    me: !mine ? null : mine.s.order === 0 ? { aboard: true as const } : { aboard: false as const, jumpMs: mine.s.jumpMs, after: after(mine.s.order) },
    delayed: delayedOf(core, t, f.nowMs),
  };
}

function resultOf(t: TableView, me: string | null): Extract<RailcarView, { phase: "result" }> {
  const entry = t.entry;
  const rider = (i: number) => {
    const s = t.seats[i];
    return { account: s.account.toBase58(), seat: s.seat + 1, me: s.account.toBase58() === me };
  };
  const jumps = t.seats
    .filter((s) => s.order !== 0)
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ account: s.account.toBase58(), ms: s.jumpMs, me: s.account.toBase58() === me }));
  if (t.outcome === "refund") {
    const rows: ResultRow[] = t.seats.map((s) => ({ ...rider(s.tableSeat), kind: "refund", txp: 0n }));
    const headline = t.reason === "nobody-jumped" ? "Nobody jumped" : "Ride void";
    const m = rows.find((r) => r.me);
    return { phase: "result", rows, entry, seated: t.seated, wallMs: t.overMs, jumps, mine: m ? { headline, txp: 0n } : null, outcome: "refund" };
  }
  const placed = t.places.filter((p) => p !== NO_SEAT);
  const txp = placesTxp(t.seated, placed.length);
  const rows: ResultRow[] = placed.map((p, k) => ({ ...rider(p), kind: "place", place: k + 1, jumpMs: t.seats[p].jumpMs, txp: txp[k] ?? 0n }));
  const early = t.seats.filter((s) => s.order !== 0 && !placed.includes(s.tableSeat)).sort((a, b) => b.order - a.order);
  rows.push(...early.map((s) => ({ ...rider(s.tableSeat), kind: "early" as const, jumpMs: s.jumpMs, txp: 0n })));
  rows.push(...t.seats.filter((s) => s.order === 0).map((s) => ({ ...rider(s.tableSeat), kind: "aboard" as const, txp: 0n })));
  const m = rows.find((r) => r.me);
  const mine = m ? { headline: m.kind === "place" ? PLACE_WORDS[(m.place ?? 1) - 1] : m.kind === "early" ? "Jumped early" : "Aboard at the blast", txp: m.txp } : null;
  return { phase: "result", rows, entry, seated: t.seated, wallMs: t.overMs, jumps, mine, outcome: "placed" };
}
