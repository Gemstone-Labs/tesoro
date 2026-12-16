import "./polyfill";
import { PublicKey, SystemProgram, type AccountMeta, type TransactionInstruction } from "@solana/web3.js";
import { coreIx, metaOf } from "./core-ix";
import { accountPda, gameRecordPda, matchPda, protectionsPda, receiptPda, shardOf, shardPda, tournamentPda, txpRecordPda } from "./core/pdas";
import coreIdlJson from "./idl/tesoro_core.json";
import { layoutOf, type IdlWithTypes } from "./idl-layout";

const coreIdl = coreIdlJson as unknown as IdlWithTypes;

/**
 * Many-seat Matches on the paid-entry core (a Railcar car; `programs/tesoro_core/src/instructions/many_seat.rs`): the car
 * record, its seat pages and seat marks, read in place, and core's instructions for them. A car holds Gemas only while it
 * boards: a seat is one entry (1 Gema), and the ride's result either gives the last off TXP or refunds every seat. No Pots,
 * lines, fees or Backing. Every field of the car is a byte array on chain (alignment 1, no padding); its offsets come from
 * the IDL's type layout (`idl-layout`). A seat page is not in the IDL (core reads it through its own bytemuck type), so its
 * layout is written here and `many-seat.layouts.test.ts` holds it to the Rust. Pure: no network calls.
 */

export const SEATS_PER_PAGE = 10;
/** Most seats a car holds (Railcar's `MAX_SEATS`), so the most seat pages a car has. */
export const MAX_CAR_SEATS = 100;
/** Most many-seat instructions one sponsored transaction carries (page refunds, or the closes of a finished car): the sponsor's limit, which the page's batches keep to. */
export const MAX_MANY_SEAT_BATCH = 12;
export const MAX_SEAT_PAGES = MAX_CAR_SEATS / SEATS_PER_PAGE;
/** Placed Players a result gives TXP to (the last three off). */
export const PLACES = 3;
/** Tournaments a settle may credit: the one stored at departure and, past its seal grace, the latest. */
export const CREDITED_TOURNAMENTS = 2;

const V2 = Buffer.from("v2");
const pda = (...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync([V2, ...seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s))], new PublicKey(coreIdlJson.address))[0];

/** Seat page `page` of `car`: `["v2", "seat_page", car, page]`. */
export const seatPagePda = (car: PublicKey, page: number) => pda("seat_page", car.toBuffer(), Uint8Array.of(page));
/** An Account's seat mark in `car`: `["v2", "seat", car, account]`. */
export const seatMarkPda = (car: PublicKey, account: PublicKey) => pda("seat", car.toBuffer(), account.toBuffer());

const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u64 = (d: Uint8Array, at: number) => dv(d).getBigUint64(at, true);
const i64 = (d: Uint8Array, at: number) => Number(dv(d).getBigInt64(at, true));
const key = (d: Uint8Array, at: number) => new PublicKey(d.subarray(at, at + 32));

export type CarStage = "boarding" | "departed" | "refunding" | "closed";
const STAGES: Record<number, CarStage> = { 0: "boarding", 1: "departed", 2: "refunding", 3: "closed" };

/** How the car ended (`RunKind` of core): a result with places, or a refund of every seat. */
export type CarEnd = "none" | "placed" | "refund";

/** A many-seat Match (`ManySeatMatch`). */
export interface CarView {
  address: PublicKey;
  /** Who paid the car's rent (it goes back there at `close_many_seat_match`). */
  payer: PublicKey;
  opener: PublicKey;
  n: bigint;
  game: PublicKey;
  /** The Game's authority: only it departs and settles. */
  settleAuthority: PublicKey;
  /** Each seat's entry, in base units (1 Gema = 1,000,000). */
  entry: bigint;
  openedAt: number;
  /** The car's absolute deadline: boarding stops `BOARDING_MARGIN_SECS` before it. */
  deadlineAbs: number;
  /** When the seat count last reached `minSeats` (0 below it). */
  minSince: number;
  /** When it first did; a step-off never clears it (Railcar's departure is 30 s after it). */
  firstMinAt: number;
  departedAt: number;
  /** From this time anyone may refund a departed car that has no result. */
  refundAfter: number;
  /** The Tournament current at departure (0 before it). */
  tournament: bigint;
  minSeats: number;
  maxSeats: number;
  /** Seats taken right now. */
  seated: number;
  /** Seats aboard at departure: the TXP budget's base (0 before it). */
  aboard: number;
  /** Seat pages created so far. */
  pages: number;
  stage: CarStage;
  /** How it ended, once its result or refund is in. */
  end: CarEnd;
  /** While refunding: seats still to be paid back. */
  owed: number;
}

/** Seats and departure stop this long before the absolute deadline (core's `BOARDING_MARGIN_SECS` = `MATCH_TIMEOUT_SECS`). */
export const BOARDING_MARGIN_SECS = 60 * 60;
export const boardingEnds = (car: Pick<CarView, "deadlineAbs">) => car.deadlineAbs - BOARDING_MARGIN_SECS;

const DISC = 8;
// Layouts are read from the IDL on first use (layoutOf caches them).
const MATCH = () => layoutOf(coreIdl, "ManySeatMatch");
const RECORD = () => layoutOf(coreIdl, "ManySeatRecord");
const INNER = () => DISC + MATCH().at.inner;
/** Absolute offset of a `ManySeatRecord` field in a car's account (the keeper's sliced scan reads these). */
export const carFieldAt = (field: string): number => {
  if (!(field in RECORD().at)) throw new Error(`No ManySeatRecord field ${field}`);
  return INNER() + RECORD().at[field];
};
/** Bytes of a car account. */
export const carLen = () => DISC + MATCH().size;

/** `RunKind` codes of core (`ledger::lifecycle`): 7 is a placed result; any other code that ends a car is a refund. */
const END_PLACED = 7;
const endOf = (code: number): CarEnd => (code === 0 ? "none" : code === END_PLACED ? "placed" : "refund");

export function decodeCar(address: PublicKey, data: Uint8Array): CarView {
  if (data.length !== carLen()) throw new Error(`A car is ${carLen()} bytes, not ${data.length}`);
  const f = carFieldAt;
  return {
    address,
    payer: key(data, DISC + MATCH().at.payer),
    opener: key(data, f("opener")),
    n: u64(data, f("n")),
    game: key(data, f("game")),
    settleAuthority: key(data, f("settle_authority")),
    entry: u64(data, f("entry")),
    openedAt: i64(data, f("opened_at")),
    deadlineAbs: i64(data, f("deadline_abs")),
    minSince: i64(data, f("min_since")),
    firstMinAt: i64(data, f("first_min_at")),
    departedAt: i64(data, f("departed_at")),
    refundAfter: i64(data, f("refund_after")),
    tournament: u64(data, f("tournament")),
    minSeats: data[f("min_seats")],
    maxSeats: data[f("max_seats")],
    seated: data[f("seated")],
    aboard: data[f("aboard")],
    pages: data[f("pages")],
    stage: STAGES[data[f("stage")]] ?? "closed",
    end: endOf(data[f("kind")]),
    owed: data[f("owed")],
  };
}

/**
 * A Match account the core before paid entry left behind: still core's, yet not a car at its own `["v2", "match", opener, n]`
 * address. That core is gone, so nothing will ever settle, refund or close it. Railcar's `old_generation_match` is the same test.
 */
export function isOldGenerationMatch(address: PublicKey, info: { owner: PublicKey; data: Uint8Array }): boolean {
  if (!info.owner.equals(CORE_ID)) return false;
  if (info.data.length !== carLen()) return true;
  return !matchPda(key(info.data, carFieldAt("opener")), u64(info.data, carFieldAt("n"))).equals(address);
}

/** One seat of a page (`ledger::many_seat::Seat`, 80 bytes: state, 7 reserved, `limit_from` i64, Player Account, seat key). */
export interface SeatView {
  /** page * 10 + slot. */
  index: number;
  state: "empty" | "seated" | "refunded";
  seated: boolean;
  /** The Player's core Account (not the wallet). */
  player: PublicKey;
  /** The seat key that plays this seat (the Player's wallet when the join named none). */
  signer: PublicKey;
  /** When the entry started counting against an Entry Limit (0: not counted). */
  limitFrom: number;
}

export interface SeatPageView {
  matchKey: PublicKey;
  payer: PublicKey;
  index: number;
  seats: SeatView[];
}

const SEAT_LEN = 80;
/** A page: discriminator 8, car 32, payer 32, bump 1, index 1, reserved 6, then ten seats. */
const PAGE_HEAD = 72;
const PAGE_LEN = DISC + PAGE_HEAD + SEAT_LEN * SEATS_PER_PAGE;
const SEAT_STATES: SeatView["state"][] = ["empty", "seated", "refunded"];

export function decodeSeatPage(data: Uint8Array): SeatPageView {
  if (data.length !== PAGE_LEN) throw new Error(`A seat page is ${PAGE_LEN} bytes, not ${data.length}`);
  const index = data[DISC + 65];
  const seats: SeatView[] = [];
  for (let i = 0; i < SEATS_PER_PAGE; i++) {
    const at = DISC + PAGE_HEAD + i * SEAT_LEN;
    const state = SEAT_STATES[data[at]] ?? "empty";
    seats.push({ index: index * SEATS_PER_PAGE + i, state, seated: state === "seated", limitFrom: i64(data, at + 8), player: key(data, at + 16), signer: key(data, at + 48) });
  }
  return { matchKey: key(data, DISC), payer: key(data, DISC + 32), index, seats };
}

export interface SeatMarkView {
  seat: number;
  matchKey: PublicKey;
  account: PublicKey;
  payer: PublicKey;
}

const MARK_LEN = DISC + 1 + 32 + 32 + 1 + 32;

export function decodeSeatMark(data: Uint8Array): SeatMarkView {
  if (data.length !== MARK_LEN) throw new Error(`A seat mark is ${MARK_LEN} bytes, not ${data.length}`);
  return { matchKey: key(data, DISC + 1), account: key(data, DISC + 33), seat: data[DISC + 65], payer: key(data, DISC + 66) };
}

// ---- Instructions ---------------------------------------------------------------------------------------------------

const CORE_ID = new PublicKey(coreIdlJson.address);
export const coreEventAuthority = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], CORE_ID)[0];
const coreEvents = () => ({ event_authority: coreEventAuthority, program: CORE_ID });
const programDataOf = (program: PublicKey) => PublicKey.findProgramAddressSync([program.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
const gameAccounts = (game: PublicKey) => ({ game_record: gameRecordPda(game), game_program: game, program_data: programDataOf(game) });

export interface JoinSeatArgs {
  /** Pays the seat page (when this join creates it) and the seat mark. */
  payer: PublicKey;
  /** The Player's wallet (it signs the entry). */
  player: PublicKey;
  /** The seat key that plays the seat (the wallet itself when there is none). */
  seatSigner: PublicKey;
  car: PublicKey;
  game: PublicKey;
  page: number;
  /** The car's entry, in base units: the terms the Player accepts. */
  entry: bigint;
}

/** `join_many_seat_match`: takes the lowest empty seat of `page` with the Player's entry. */
export function joinSeatIx(a: JoinSeatArgs): TransactionInstruction {
  const account = accountPda(a.player);
  return coreIx(
    "join_many_seat_match",
    {
      payer: a.payer,
      player_authority: a.player,
      seat_signer: a.seatSigner,
      ...gameAccounts(a.game),
      player_account: account,
      protections: protectionsPda(account),
      match_state: a.car,
      seat_page: seatPagePda(a.car, a.page),
      seat_mark: seatMarkPda(a.car, account),
      ...coreEvents(),
    },
    { page: a.page, entry: a.entry },
  );
}

/** The page a join should name: the first page with an empty seat, or the next page to create. */
export function joinPage(car: Pick<CarView, "pages" | "maxSeats">, pages: SeatPageView[]): number {
  for (const p of [...pages].sort((x, y) => x.index - y.index)) if (p.seats.some((s) => p.index * SEATS_PER_PAGE + (s.index % SEATS_PER_PAGE) < car.maxSeats && s.state === "empty")) return p.index;
  return car.pages;
}

export interface StepOffArgs {
  /** The seat's wallet or its seat key. */
  caller: PublicKey;
  car: PublicKey;
  seat: SeatView;
  /** Who paid the seat's mark (it gets the rent back). */
  markPayer: PublicKey;
}

/** `step_off_many_seat_match`: before departure; the entry comes back at once and the seat and its mark close. */
export function stepOffIx(a: StepOffArgs): TransactionInstruction {
  return coreIx(
    "step_off_many_seat_match",
    {
      caller: a.caller,
      match_state: a.car,
      seat_page: seatPagePda(a.car, Math.floor(a.seat.index / SEATS_PER_PAGE)),
      player_account: a.seat.player,
      protections: protectionsPda(a.seat.player),
      seat_mark: seatMarkPda(a.car, a.seat.player),
      mark_payer: a.markPayer,
      ...coreEvents(),
    },
    { seat: a.seat.index },
  );
}

/**
 * `refund_many_seat_match`: anyone, once a car's refund is allowed (Boarding after boarding ended, Departed from its
 * `refundAfter`, or at once on a changed build). `caller` pays the receipt's rent.
 */
export const refundCarIx = (caller: PublicKey, car: Pick<CarView, "address" | "game">): TransactionInstruction =>
  coreIx("refund_many_seat_match", { caller, payer: caller, ...gameAccounts(car.game), match_state: car.address, receipt: receiptPda(car.address), system_program: SystemProgram.programId, ...coreEvents() });

/**
 * `refund_many_seat_page`: anyone; pays back every taken seat of `page` of a refunding car. Remaining = each seat's Account
 * and its Protections (core finds them by address; Protections matter only to a seat whose entry counted against an Entry Limit).
 */
export function refundSeatPageIx(caller: PublicKey, car: PublicKey, page: SeatPageView): TransactionInstruction {
  const taken = page.seats.filter((s) => s.state === "seated");
  const remaining: AccountMeta[] = taken.flatMap((s) => [metaOf(s.player, true), ...(s.limitFrom !== 0 ? [metaOf(protectionsPda(s.player), true)] : [])]);
  return coreIx("refund_many_seat_page", { caller, match_state: car, seat_page: seatPagePda(car, page.index), ...coreEvents() }, { page: page.index }, remaining);
}

/** `close_many_seat_match`: a Closed car; the rent goes back to its payer. */
export const closeCarIx = (caller: PublicKey, car: Pick<CarView, "address" | "payer">): TransactionInstruction => coreIx("close_many_seat_match", { caller, match_state: car.address, payer: car.payer });

/** `close_seat_page`: a page of a Closed (or gone) car; the rent goes back to the page's payer. */
export const closeSeatPageIx = (caller: PublicKey, car: PublicKey, page: Pick<SeatPageView, "index" | "payer">): TransactionInstruction =>
  coreIx("close_seat_page", { caller, car, seat_page: seatPagePda(car, page.index), payer: page.payer }, { page: page.index });

/** `close_seat_mark`: the mark of an Account in a Closed (or gone) car; the rent goes back to the mark's payer. */
export const closeSeatMarkIx = (caller: PublicKey, car: PublicKey, account: PublicKey, payer: PublicKey): TransactionInstruction =>
  coreIx("close_seat_mark", { caller, car, seat_mark: seatMarkPda(car, account), payer });

/**
 * The remaining accounts of Railcar's `finalize` after the car's pages, which core's `settle_many_seat_match` reads by
 * address: the Tournament stored at departure and, once its seal grace has passed, the latest; and, in the Tournament the
 * TXP goes to, each placed Player's TXP record and shard (the shares are core's, so they are not known here).
 */
export function placedRemaining(o: { tournament: bigint; latest: bigint; players: PublicKey[]; credited: bigint[] }): AccountMeta[] {
  const out: AccountMeta[] = [];
  const add = (pubkey: PublicKey, isWritable: boolean) => {
    if (!out.some((x) => x.pubkey.equals(pubkey))) out.push({ pubkey, isSigner: false, isWritable });
  };
  add(tournamentPda(o.tournament), false);
  if (o.latest !== o.tournament) add(tournamentPda(o.latest), false);
  for (const n of o.credited) {
    for (const p of o.players) {
      add(txpRecordPda(n, p), true);
      add(shardPda(n, shardOf(p)), true);
    }
  }
  return out;
}
