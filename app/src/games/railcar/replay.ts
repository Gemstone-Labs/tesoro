/**
 * A finished ride replayed from its record: the draw gives the crash point, the Tell leads and the false screws; the
 * revealed Brakes turn track positions into ride-clock times; the Jump times give the places (and, on a round 1 car, each
 * early refund). The TXP rule then gives each place its TXP. The replay is held against what the chain recorded (core's
 * places and their TXP), so anyone can check a ride.
 */
import { railcarTxp } from "../../lib/tournament/rules";
import { RULES_CURRENT, impactMs as clockAt, positionMs, refundPct, ride, type RulesVersion } from "./engine";
import type { RideReason } from "./chain";
import type { RailcarView, ResultRow } from "./view";
import { PLACE_WORDS, clock as rideClock, tenths } from "./words";

/** What the Match history keeps of a ride (Railcar's `RideSettled` plus core's places and fees). */
export interface RideRecord {
  entry: bigint;
  outcome: "placed" | "refund";
  reason: RideReason | "outage";
  /** The VRF output, null when it never came (a void ride). */
  draw: Uint8Array | null;
  /** Every counted Brake: the core seat and the ride ms of the press. */
  brakes: { seat: number; ms: number }[];
  /** Every seated Player: core seat, Account, Jump order (0 aboard at Impact) and ms. */
  seats: { seat: number; player: string; order: number; jumpMs: number }[];
  /** Core's places, first place (last off) first: the seat and the TXP it earned. */
  places: { seat: number; txp: bigint }[];
  /** The rules the car left under (today's when not said): its odds, Tells and refunds replay under them. */
  rules?: RulesVersion;
}

export interface ReplayTell {
  stage: "screws" | "panel" | "sparks";
  /** The draw's lead: track ms before the wall the Tell starts, which may be longer than the ride ran; null when the ride did not show it. */
  leadMs: number | null;
  /** Ride-clock ms it showed (later than its track position when a Brake ran, never before the start); null when the ride did not show it. */
  atMs: number | null;
  /** Ride-clock ms from the Tell showing to the blast, in whole tenths so it subtracts exactly from the clock readings; null when the ride did not show it. */
  blastLeadMs: number | null;
}

/**
 * A Tell on the ride clock. The draw's lead counts track ms back from the wall, so a Tell drawn earlier than the ride
 * began shows at the start, and a Brake slows the car and puts the blast later: the interval the Player felt is the
 * blast on the clock less the moment the Tell showed, both read in tenths.
 */
export function tellOnClock(presses: readonly number[], crashMs: number, leadMs: number | null): Pick<ReplayTell, "atMs" | "blastLeadMs"> {
  if (leadMs === null) return { atMs: null, blastLeadMs: null };
  const atMs = clockAt(presses, Math.max(0, crashMs - leadMs));
  return { atMs, blastLeadMs: (tenths(clockAt(presses, crashMs)) - tenths(atMs)) * 100 };
}

export interface ReplaySeat {
  seat: number;
  player: string;
  kind: "place" | "early" | "aboard" | "refund";
  /** 1 = last off. */
  place?: number;
  jumpMs?: number;
  /** Track ms at the Jump. */
  positionMs?: number;
  /** Early-jump refund step at the Jump's track position (0 since rules round 2). */
  refundPct?: number;
  /** The Player's own Brake, ride ms of the press. */
  brakeMs: number | null;
  /** TXP the seat earned by the rules (a place's share; 0 otherwise). */
  txp: bigint;
}

export interface RideReplay {
  /** Track ms of the wall; null without a draw. */
  crashMs: number | null;
  /** Ride-clock ms of Impact once every Brake is counted; null without a draw. */
  impactMs: number | null;
  tells: ReplayTell[];
  /** Ride-clock ms of each false screw. */
  falseScrewsMs: number[];
  seats: ReplaySeat[];
  /** The record says what the replay says. */
  agrees: boolean;
  differences: string[];
}

const STAGES: ReplayTell["stage"][] = ["screws", "panel", "sparks"];

export function replayRide(rec: RideRecord): RideReplay {
  const presses = rec.brakes.map((b) => b.ms).sort((a, b) => a - b);
  const brakeOf = new Map(rec.brakes.map((b) => [b.seat, b.ms]));
  const rules = rec.rules ?? RULES_CURRENT;
  const d = rec.draw ? ride(rec.draw, { rules }) : null;
  const onClock = (trackMs: number) => clockAt(presses, trackMs);
  const impact = d ? onClock(d.crashMs) : null;
  const tells: ReplayTell[] = d
    ? [d.screwLeadMs, d.boltLeadMs, d.sparkLeadMs].map((leadMs, i) => ({ stage: STAGES[i], leadMs, ...tellOnClock(presses, d.crashMs, leadMs) }))
    : [];
  const base = (s: RideRecord["seats"][number]) => ({ seat: s.seat, player: s.player, brakeMs: brakeOf.get(s.seat) ?? null });
  const shown = (seat: number) => seat + 1;

  const differences: string[] = [];
  const replay = (seats: ReplaySeat[]): RideReplay => ({ crashMs: d?.crashMs ?? null, impactMs: impact, tells, falseScrewsMs: d ? d.falseScrews.map(onClock) : [], seats, agrees: differences.length === 0, differences });

  if (rec.outcome === "refund") {
    if (rec.reason === "nobody-jumped") for (const s of rec.seats) if (s.order !== 0) differences.push(`Seat ${shown(s.seat)} jumped at ${rideClock(s.jumpMs)}, but the ride was refunded as nobody jumped.`);
    rec.places.forEach((p, i) => differences.push(`Place ${i + 1} went to seat ${shown(p.seat)} on a full refund, the replay gives nobody.`));
    return replay(rec.seats.map((s) => ({ ...base(s), kind: "refund" as const, txp: 0n })));
  }

  const jumpers = rec.seats.filter((s) => s.order !== 0).sort((a, b) => a.jumpMs - b.jumpMs || a.order - b.order);
  for (const s of [...jumpers].sort((a, b) => a.seat - b.seat))
    if (impact !== null && s.jumpMs >= impact) differences.push(`Seat ${shown(s.seat)} jumped at ${rideClock(s.jumpMs)}, after the bomb at ${rideClock(impact)}.`);
  // The last three off, last first.
  const placed = jumpers.slice(-3).reverse();
  const placeOf = new Map(placed.map((s, i) => [s.seat, i + 1]));

  const early = new Map<number, number>();
  for (const s of rec.seats) {
    if (s.order === 0 || placeOf.has(s.seat)) continue;
    early.set(s.seat, positionMs(presses, s.jumpMs));
  }
  const txp = railcarTxp(rec.seats.length, rec.entry, placed.length) ?? [];

  const seats: ReplaySeat[] = rec.seats.map((s) => {
    const place = placeOf.get(s.seat);
    if (place) return { ...base(s), kind: "place", place, jumpMs: s.jumpMs, txp: txp[place - 1] ?? 0n };
    if (s.order === 0) return { ...base(s), kind: "aboard", txp: 0n };
    const at = early.get(s.seat)!;
    return { ...base(s), kind: "early", jumpMs: s.jumpMs, positionMs: at, refundPct: refundPct(at, rules), txp: 0n };
  });
  const places = Math.max(placed.length, rec.places.length);
  for (let i = 0; i < places; i++) {
    const got = rec.places[i];
    const want = placed[i];
    if (got?.seat !== want?.seat) {
      differences.push(`Place ${i + 1} went to ${got === undefined ? "nobody" : `seat ${shown(got.seat)}`}, the replay gives ${want === undefined ? "nobody" : `seat ${shown(want.seat)}`}.`);
      continue;
    }
    if (got.txp !== txp[i]) differences.push(`Place ${i + 1} (seat ${shown(got.seat)}) earned ${got.txp} TXP, the replay gives ${txp[i]}.`);
  }
  return replay(seats);
}

/**
 * The Result screen's model of a replayed ride, as `me` (a core Account, null for anyone else) sees it: the same podium,
 * rows and wall strip the live Result shows.
 */
export function replayView(rec: RideRecord, r: RideReplay, me: string | null): Extract<RailcarView, { phase: "result" }> {
  const rider = (s: ReplaySeat) => ({ account: s.player, seat: s.seat + 1, me: s.player === me });
  const order: ReplaySeat["kind"][] = ["place", "early", "aboard", "refund"];
  const rows: ResultRow[] = [...r.seats]
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.place ?? 0) - (b.place ?? 0) || (b.jumpMs ?? 0) - (a.jumpMs ?? 0))
    .map((s) => ({ ...rider(s), kind: s.kind, place: s.place, jumpMs: s.jumpMs, txp: s.txp }));
  const jumps = r.seats
    .filter((s) => s.jumpMs !== undefined)
    .sort((a, b) => (a.jumpMs ?? 0) - (b.jumpMs ?? 0))
    .map((s) => ({ account: s.player, ms: s.jumpMs ?? 0, me: s.player === me }));
  const m = rows.find((x) => x.me);
  const headline = (x: ResultRow) => (x.kind === "place" ? PLACE_WORDS[(x.place ?? 1) - 1] : x.kind === "early" ? "Jumped early" : x.kind === "aboard" ? "Aboard at the blast" : rec.reason === "nobody-jumped" ? "Nobody jumped" : "Ride void");
  return {
    phase: "result",
    rows,
    entry: rec.entry,
    seated: rec.seats.length,
    wallMs: r.impactMs ?? 0,
    jumps,
    mine: m ? { headline: headline(m), txp: m.txp } : null,
    outcome: rec.outcome,
  };
}
