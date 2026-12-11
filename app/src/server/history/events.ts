import * as anchor from "@coral-xyz/anchor";
import type { IdlField } from "@coral-xyz/anchor/dist/cjs/idl";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import railcarIdl from "../../lib/chain/idl/railcar.json";
import type { StoredRide } from "../../lib/chain/ride-record";
import { GEMA } from "../../lib/chain/core/money";

const CORE = new PublicKey((coreIdl as { address: string }).address);
const EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], CORE)[0].toBase58();
/** Anchor's event-CPI instruction tag: the first 8 bytes of the data of the self-call that carries an event. */
const EVENT_TAG = Buffer.from("e445a52e51cb9a1d", "hex");
/** Decoded event fields keep the IDL's snake_case names. */
const coder = new anchor.BorshEventCoder(coreIdl as anchor.Idl);
/** Railcar: its `finalize` reveals the ride (event-CPI under Railcar's own event authority). */
const RAILCAR = new PublicKey((railcarIdl as { address: string }).address);
const RAILCAR_EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], RAILCAR)[0].toBase58();
const railcarCoder = new anchor.BorshEventCoder(railcarIdl as anchor.Idl);
/** `RideRevealed` as the program emitted it before the rules byte at its tail (Railcar ticket 31): the same event, shorter. */
function legacyRevealCoder() {
  const idl = railcarIdl as anchor.Idl;
  const reveal = idl.types?.find((t) => t.name === "RideRevealed");
  if (!reveal || reveal.type.kind !== "struct" || !reveal.type.fields) throw new Error("Missing RideRevealed layout");
  const named = reveal.type.fields;
  if (!named.every((f): f is IdlField => typeof f === "object" && f !== null && "name" in f)) throw new Error("RideRevealed requires named fields");
  return new anchor.BorshEventCoder({ ...idl, events: idl.events?.filter((e) => e.name === "RideRevealed"), types: idl.types?.map((t) => (t === reveal ? { ...reveal, type: { ...reveal.type, fields: named.filter((f) => f.name !== "rules") } } : t)) });
}
const legacyReveal = legacyRevealCoder();
export interface InnerInstruction {
  programId: string;
  accounts: string[];
  data: Uint8Array;
}

const key = (v: unknown) => new PublicKey(v as PublicKey).toBase58();
const num = (v: unknown) => Number((v as { toString(): string }).toString());

export interface MatchRunStartedRecord {
  type: "start";
  opener: string;
  n: bigint;
  game: string;
  /** 0 win, 1 no-show, 2 draw, 3 cancelled, 4 abandoned, 5 game upgraded, 6 refunded by game. */
  kind: number;
  /** 0 opened, 1 joined; null when there is none. */
  winnerSide: 0 | 1 | null;
  entry: number;
  /** The entry in base units, exactly (`entry` is whole Gemas). */
  entryExact?: string;
  feesExact?: [string, string, string];
  /** Gemas taken from the Pot: Platform, Studio, Leaderboard. Always zero on the paid-entry core (a Match takes no fee). */
  fees: [number, number, number];
  aPlayer: string;
  aFunder: string;
  bPlayer: string | null;
  bFunder: string | null;
  challenge: boolean;
  asset: number;
  openedAt: number;
  ts: number;
  /** Each side's Player share of a Backing, in bps (0 for an unbacked side). */
  aShareBps: number;
  bShareBps: number;
}
export interface MatchWonRecord {
  type: "won";
  opener: string;
  n: bigint;
  game: string;
  entry: number;
  entryExact?: string;
  poolFeeExact?: string;
  winner: string;
  funder: string;
  loser: string;
  /** TXP the win earned (zero for a private Match). */
  txp: number;
  /** The Tournament the TXP counts in (zero for a private Match). */
  tournament: number;
  ts: number;
  challenge: boolean;
  asset: number;
  openedAt: number;
}
export interface MatchChunkRecord {
  type: "chunk";
  opener: string;
  n: bigint;
  chunkNo: number;
  steps: number;
  done: boolean;
  blocked: boolean;
  /** A many-seat chunk: where each entry-back and refund line went (the history's refund rows when no ride was revealed). */
  seatLines?: SeatLineRef[];
}
export interface MatchSettledRecord {
  type: "settled";
  opener: string;
  n: bigint;
  kind: number;
  chunks: number;
}
/** The start of a many-seat Match's run (`ManySeatRunStarted`) with its paid places, first place first. */
export interface ManySeatStartRecord {
  type: "seats-start";
  opener: string;
  n: bigint;
  /** The car's account: a `SeatRefunded` names only this, so the history stores it with the start. */
  car: string;
  game: string;
  /** 0 win, 4 abandoned, 5 Game upgraded, 6 refunded by the Game. */
  kind: number;
  entry: number;
  seated: number;
  /** The settle time (a car records no open time on this event). */
  openedAt: number;
  ts: number;
  places: StoredRide["places"];
}
/**
 * One seat paid back (`SeatRefunded`). The event names the car, not the Match id: the history resolves `car` to the Match
 * its start record stored, so `opener` and `n` are unknown here (empty and 0).
 */
export interface SeatRefundedRecord {
  type: "seat-refund";
  opener: "";
  n: 0n;
  car: string;
  seat: number;
  player: string;
  /** Base units returned. */
  gemas: string;
}
/** A finished Railcar ride as `reveal_ride` published it (`RideRevealed`, Railcar's own event authority). */
export interface RideRevealedRecord {
  type: "ride";
  opener: string;
  n: bigint;
  ride: Omit<StoredRide, "places" | "fees">;
}
/** The seats a many-seat chunk sent Gemas home to: each line's seat, purpose (3 entry back, 5 early refund) and recipient Account. */
export interface SeatLineRef {
  seat: number;
  purpose: number;
  recipient: string;
}
export type MatchRecord = (MatchRunStartedRecord | MatchWonRecord | MatchChunkRecord | MatchSettledRecord | ManySeatStartRecord | RideRevealedRecord | SeatRefundedRecord) & { coreEvent?: string };

const ZERO = PublicKey.default.toBase58();
const opt = (k: string) => (k === ZERO ? null : k);

/** Whole Gemas of a base-unit amount (entries are whole Gemas: 1, 5, 10). */
const gemas = (v: unknown) => Number(BigInt((v as { toString(): string }).toString()) / GEMA);

/** The records of one core event: `MatchClosed` (how any Match ended) is the history's start and settled records; `MatchWon` its win. */
function toRecords(name: string, d: any): MatchRecord[] {
  if (name === "SeatRefunded") return [{ type: "seat-refund", opener: "", n: 0n, car: key(d.car), seat: d.seat, player: key(d.player), gemas: d.gemas.toString() }];
  // Only the events below name a Match; a car's boarding events (SeatTaken, SeatSteppedOff, ...) have no opener and no record.
  if (name !== "MatchClosed" && name !== "MatchWon" && name !== "ManySeatSettled") return [];
  const id = { opener: key(d.opener), n: BigInt(d.n.toString()) };
  switch (name) {
    case "MatchClosed": {
      const aPlayer = key(d.a_player);
      const bPlayer = opt(key(d.b_player));
      return [
        {
          type: "start",
          ...id,
          game: key(d.game),
          kind: d.kind,
          winnerSide: d.winner === 0 || d.winner === 1 ? d.winner : null,
          entry: gemas(d.entry),
          entryExact: d.entry.toString(),
          feesExact: ["0", "0", "0"],
          fees: [0, 0, 0],
          aPlayer,
          aFunder: aPlayer,
          bPlayer,
          bFunder: bPlayer,
          challenge: d.private,
          asset: d.asset,
          openedAt: num(d.opened_at),
          ts: num(d.ts),
          aShareBps: 0,
          bShareBps: 0,
        },
        { type: "settled", ...id, kind: d.kind, chunks: 0 },
      ];
    }
    case "MatchWon":
      return [
        {
          type: "won",
          ...id,
          game: key(d.game),
          entry: gemas(d.entry),
          entryExact: d.entry.toString(),
          winner: key(d.player),
          funder: key(d.player),
          loser: key(d.loser),
          txp: num(d.txp),
          tournament: num(d.tournament),
          ts: num(d.ts),
          challenge: d.private,
          asset: d.asset,
          openedAt: num(d.opened_at),
        },
      ];
    case "ManySeatSettled": {
      // core's `RunKind::Placed` (7) is the history's win (0): the Match with places and their TXP.
      const kind = d.kind === 7 ? 0 : d.kind;
      const places = (d.places as any[]).map((p, i) => ({ place: i + 1, seat: p.seat as number, player: key(p.player), txp: num(p.txp) }));
      return [
        {
          type: "seats-start",
          ...id,
          car: key(d.car),
          game: key(d.game),
          kind,
          entry: gemas(d.entry),
          seated: d.aboard,
          openedAt: num(d.ts),
          ts: num(d.ts),
          places,
        },
        { type: "settled", ...id, kind, chunks: 0 },
      ];
    }
    default:
      return [];
  }
}

const RIDE_OUTCOMES = { 1: "placed", 2: "refund" } as const;
const RIDE_REASONS = ["none", "played", "nobody-jumped", "no-draw", "outage"] as const;
const hex = (b: ArrayLike<number>) => Buffer.from(Uint8Array.from(b)).toString("hex");

/**
 * Railcar's `RideRevealed` records in this transaction: event-CPIs Railcar issued under its own event authority. One of
 * those that does not decode fails the transaction closed (it stays pending).
 */
function rideRecords(inner: InnerInstruction[]): RideRevealedRecord[] {
  const out: RideRevealedRecord[] = [];
  for (const ix of inner) {
    if (ix.programId !== RAILCAR.toBase58() || ix.accounts[0] !== RAILCAR_EVENT_AUTHORITY) continue;
    const data = Buffer.from(ix.data);
    if (data.length <= 8 || !data.subarray(0, 8).equals(EVENT_TAG)) continue;
    const encoded = data.subarray(8).toString("base64");
    let event;
    try {
      event = railcarCoder.decode(encoded);
    } catch {
      event = null;
    }
    if (!event) {
      try {
        event = legacyReveal.decode(encoded);
      } catch {
        event = null;
      }
    }
    if (!event) throw new Error("Cannot decode a Railcar event; history cursor must wait");
    if (event.name !== "RideRevealed") continue;
    const d = event.data;
    const outcome = RIDE_OUTCOMES[d.outcome as 1 | 2];
    if (!outcome) throw new Error("A RideRevealed with no outcome; history cursor must wait");
    const draw = Uint8Array.from(d.draw);
    out.push({
      type: "ride",
      opener: key(d.opener),
      n: BigInt(d.n.toString()),
      ride: {
        carNo: d.car_no.toString(),
        outcome,
        reason: RIDE_REASONS[d.reason] ?? "none",
        draw: draw.some((b) => b !== 0) ? hex(draw) : null,
        brakes: d.brakes.map((b: any) => ({ seat: b.seat, ms: b.ms })),
        seats: d.seats.map((s: any) => ({ seat: s.seat, player: key(s.player), order: s.order, jumpMs: s.jump_ms })),
        ...(typeof d.rules === "number" && d.rules > 0 ? { rules: d.rules as 1 | 2 | 3 } : {}),
      },
    });
  }
  return out;
}

/**
 * The Match records among a transaction's inner instructions. Only an event-CPI that tesoro_core itself
 * issued counts: the instruction's program is tesoro_core and its first account is core's event-authority
 * PDA, which only core can sign for. A log line printed by any other program, or the same bytes sent as
 * another program's instruction, is ignored (the Fake-wins fix of 93e7960, kept for event-CPI).
 */
export function decodeMatchRecords(inner: InnerInstruction[]): MatchRecord[] {
  const out: MatchRecord[] = [];
  for (const ix of inner) {
    if (ix.programId !== CORE.toBase58() || ix.accounts[0] !== EVENT_AUTHORITY) continue;
    const data = Buffer.from(ix.data);
    if (data.length <= 8 || !data.subarray(0, 8).equals(EVENT_TAG)) continue;
    let event;
    try {
      event = coder.decode(data.subarray(8).toString("base64"));
    } catch {
      continue;
    }
    if (event) for (const r of toRecords(event.name, event.data)) out.push({ ...r, coreEvent: data.toString("base64") });
  }
  return [...out, ...rideRecords(inner)];
}

/** Events of the given names that tesoro_core itself emitted (the same program and event-authority checks as `decodeMatchRecords`). */
export function decodeCoreEvents(inner: InnerInstruction[], names: string[]): { name: string; data: any }[] {
  const out: { name: string; data: any }[] = [];
  for (const ix of inner) {
    if (ix.programId !== CORE.toBase58() || ix.accounts[0] !== EVENT_AUTHORITY) continue;
    const data = Buffer.from(ix.data);
    if (data.length <= 8 || !data.subarray(0, 8).equals(EVENT_TAG)) continue;
    let event;
    try {
      event = coder.decode(data.subarray(8).toString("base64"));
    } catch {
      continue;
    }
    if (event && names.includes(event.name)) out.push({ name: event.name, data: event.data });
  }
  return out;
}

/** The inner instructions of a `getTransaction` response (maxSupportedTransactionVersion 0), failed transactions excluded. */
export function innerInstructionsOf(tx: {
  meta: { err: unknown; innerInstructions?: { instructions: { programIdIndex: number; accounts: number[]; data: string }[] }[] | null; loadedAddresses?: { writable: PublicKey[]; readonly: PublicKey[] } } | null;
  transaction: { message: { staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[] } };
}): InnerInstruction[] {
  if (!tx.meta || tx.meta.err) return [];
  const m = tx.transaction.message;
  const keys = [...(m.staticAccountKeys ?? m.accountKeys ?? []), ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])].map((k) => k.toBase58());
  return (tx.meta.innerInstructions ?? []).flatMap((g) =>
    g.instructions.map((i) => ({ programId: keys[i.programIdIndex], accounts: i.accounts.map((a) => keys[a]), data: bs58.decode(i.data) })),
  );
}
