import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import idl from "./idl/tesoro_core.json";
import { carFieldAt, carLen, closeCarIx, closeSeatMarkIx, closeSeatPageIx, decodeCar, decodeSeatMark, decodeSeatPage, joinPage, joinSeatIx, refundSeatPageIx, seatMarkPda, seatPagePda, stepOffIx, type SeatView } from "./many-seat";
import { CORE_ID as TESORO_CORE, matchPda } from "./core/pdas";

const key = () => Keypair.generate().publicKey;
const DISC = 8;

/** A car as the program writes it: a payer and every field of its record at the offsets the IDL names (the rest zero). */
function carBytes(o: { payer: PublicKey; opener: PublicKey; game?: PublicKey; n: bigint; entry: bigint; stage: number; kind?: number; fields?: Record<string, number | bigint> }): Buffer {
  const d = Buffer.alloc(carLen());
  const put = (field: string, v: number | bigint, size: number) => {
    const at = carFieldAt(field);
    if (size === 8) d.writeBigInt64LE(BigInt(v), at);
    else d[at] = Number(v);
  };
  o.payer.toBuffer().copy(d, DISC + 1 + 2 + 4 + 1);
  o.opener.toBuffer().copy(d, carFieldAt("opener"));
  (o.game ?? PublicKey.default).toBuffer().copy(d, carFieldAt("game"));
  d.writeBigUInt64LE(o.n, carFieldAt("n"));
  d.writeBigUInt64LE(o.entry, carFieldAt("entry"));
  d[carFieldAt("stage")] = o.stage;
  d[carFieldAt("kind")] = o.kind ?? 0;
  for (const [f, v] of Object.entries(o.fields ?? {})) put(f, v, ["min_seats", "max_seats", "seated", "aboard", "pages", "owed"].includes(f) ? 1 : 8);
  return d;
}

const seatBytes = (state: number, player: PublicKey, signer: PublicKey, limitFrom = 0) => {
  const d = Buffer.alloc(80);
  d[0] = state;
  d.writeBigInt64LE(BigInt(limitFrom), 8);
  player.toBuffer().copy(d, 16);
  signer.toBuffer().copy(d, 48);
  return d;
};

describe("many-seat account decoders read what the program writes", () => {
  it("a car: id, entry, seat bounds, countdown times, stage, the aboard count and the way it ended", () => {
    const opener = key();
    const payer = key();
    const game = key();
    const data = carBytes({
      payer,
      opener,
      game,
      n: 7n,
      entry: 1_000_000n,
      stage: 1,
      kind: 7,
      fields: { opened_at: 1_000, deadline_abs: 605_800, min_since: 1_050, first_min_at: 1_040, departed_at: 1_070, refund_after: 87_470, tournament: 4n, min_seats: 5, max_seats: 100, seated: 5, aboard: 5, pages: 1, owed: 0 },
    });
    const address = matchPda(opener, 7n);
    const car = decodeCar(address, data);
    expect(car.address.equals(address)).toBe(true);
    expect([car.opener, car.payer, car.game].map((k) => k.toBase58())).toEqual([opener, payer, game].map((k) => k.toBase58()));
    expect([car.n, car.entry, car.tournament]).toEqual([7n, 1_000_000n, 4n]);
    expect([car.minSeats, car.maxSeats, car.seated, car.aboard, car.pages]).toEqual([5, 100, 5, 5, 1]);
    expect([car.openedAt, car.deadlineAbs, car.minSince, car.firstMinAt, car.departedAt, car.refundAfter]).toEqual([1_000, 605_800, 1_050, 1_040, 1_070, 87_470]);
    expect([car.stage, car.end]).toEqual(["departed", "placed"]);
  });

  it("every stage byte and every way a car ends", () => {
    const base = { payer: key(), opener: key(), n: 0n, entry: 1_000_000n };
    const at = (stage: number, kind: number) => decodeCar(key(), carBytes({ ...base, stage, kind }));
    expect([0, 1, 2, 3].map((st) => at(st, 0).stage)).toEqual(["boarding", "departed", "refunding", "closed"]);
    expect([at(2, 3).end, at(3, 7).end, at(1, 0).end]).toEqual(["refund", "placed", "none"]);
  });

  it("a car of another size is refused", () => {
    expect(() => decodeCar(key(), Buffer.alloc(carLen() - 1))).toThrow(/A car is/);
  });

  it("a seat page: ten seats with state, Player, seat key and Entry Limit start", () => {
    const match = key();
    const payer = key();
    const ana = key();
    const anaKey = key();
    const data = Buffer.alloc(DISC + 72 + 10 * 80);
    match.toBuffer().copy(data, DISC);
    payer.toBuffer().copy(data, DISC + 32);
    data[DISC + 65] = 1;
    seatBytes(1, ana, anaKey, 1_790_000_000).copy(data, DISC + 72 + 2 * 80);
    seatBytes(2, key(), key()).copy(data, DISC + 72 + 5 * 80);
    const page = decodeSeatPage(data);
    expect(page.index).toBe(1);
    expect(page.matchKey.equals(match)).toBe(true);
    expect(page.payer.equals(payer)).toBe(true);
    expect(page.seats).toHaveLength(10);
    expect(page.seats.map((s) => s.state)).toEqual(["empty", "empty", "seated", "empty", "empty", "refunded", "empty", "empty", "empty", "empty"]);
    const s = page.seats[2];
    expect([s.index, s.seated, s.limitFrom]).toEqual([12, true, 1_790_000_000]);
    expect(s.player.equals(ana)).toBe(true);
    expect(s.signer.equals(anaKey)).toBe(true);
    expect(page.seats[5].seated).toBe(false);
  });

  it("a seat page of another size is refused", () => {
    expect(() => decodeSeatPage(Buffer.alloc(100))).toThrow(/A seat page is/);
  });

  it("a seat mark: which seat, whose, and who paid it", () => {
    const match = key();
    const ana = key();
    const payer = key();
    const data = Buffer.alloc(DISC + 1 + 32 + 32 + 1 + 32);
    match.toBuffer().copy(data, DISC + 1);
    ana.toBuffer().copy(data, DISC + 33);
    data[DISC + 65] = 12;
    payer.toBuffer().copy(data, DISC + 66);
    const m = decodeSeatMark(data);
    expect(m.seat).toBe(12);
    expect([m.matchKey, m.account, m.payer].map((k) => k.toBase58())).toEqual([match, ana, payer].map((k) => k.toBase58()));
  });

  it("pages and marks sit at the program's v2 seeds", () => {
    const match = key();
    const ana = key();
    expect(seatPagePda(match, 3).equals(PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("seat_page"), match.toBuffer(), Buffer.from([3])], TESORO_CORE)[0])).toBe(true);
    expect(seatMarkPda(match, ana).equals(PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("seat"), match.toBuffer(), ana.toBuffer()], TESORO_CORE)[0])).toBe(true);
  });
});

describe("many-seat instructions name the accounts the program checks", () => {
  const spec = (name: string) => (idl as unknown as { instructions: { name: string; accounts: { name: string }[] }[] }).instructions.find((i) => i.name === name)!;
  const named = (ix: { keys: { pubkey: PublicKey }[] }, name: string) => Object.fromEntries(spec(name).accounts.map((a, i) => [a.name, ix.keys[i].pubkey]));
  const car = key();
  const seatOf = (o: Partial<SeatView>): SeatView => ({ index: 12, state: "seated", seated: true, player: key(), signer: key(), limitFrom: 0, ...o });
  const protections = (a: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("protections"), a.toBuffer()], TESORO_CORE)[0];

  it("a step-off names the seat's page, Account, Protections and mark, and who gets the mark's rent", () => {
    const ana = key();
    const payer = key();
    const seat = seatOf({ player: ana });
    const a = named(stepOffIx({ caller: ana, car, seat, markPayer: payer }), "step_off_many_seat_match");
    expect(a.match_state.equals(car)).toBe(true);
    expect(a.seat_page.equals(seatPagePda(car, 1))).toBe(true);
    expect(a.player_account.equals(ana)).toBe(true);
    expect(a.protections.equals(protections(ana))).toBe(true);
    expect(a.seat_mark.equals(seatMarkPda(car, ana))).toBe(true);
    expect(a.mark_payer.equals(payer)).toBe(true);
  });

  it("a join names the car, the page, the Player's mark and Account, the seat key and the Game; its data is the page and the entry", () => {
    const wallet = key();
    const seatKey = key();
    const game = key();
    const ix = joinSeatIx({ payer: wallet, player: wallet, seatSigner: seatKey, car, game, page: 2, entry: 1_000_000n });
    const a = named(ix, "join_many_seat_match");
    expect(a.match_state.equals(car)).toBe(true);
    expect(a.seat_page.equals(seatPagePda(car, 2))).toBe(true);
    expect(a.seat_signer.equals(seatKey)).toBe(true);
    expect(a.game_program.equals(game)).toBe(true);
    expect(a.player_authority.equals(wallet)).toBe(true);
    expect(ix.keys.find((k) => k.pubkey.equals(wallet))?.isSigner).toBe(true);
    expect(ix.keys.find((k) => k.pubkey.equals(seatKey))?.isSigner).toBe(true);
    expect(ix.data.subarray(9, 17).readBigUInt64LE()).toBe(1_000_000n);
  });

  it("a join names the first page with an empty seat, or the next page when every page is full", () => {
    const full = { index: 0, matchKey: car, payer: car, seats: Array.from({ length: 10 }, (_, i) => seatOf({ index: i })) };
    expect(joinPage({ pages: 1, maxSeats: 100 }, [full])).toBe(1);
    const gap = { ...full, seats: full.seats.map((s, i) => (i === 4 ? { ...s, state: "empty" as const, seated: false } : s)) };
    expect(joinPage({ pages: 1, maxSeats: 100 }, [gap])).toBe(0);
  });

  it("the closes: the car's rent to its payer, a page's to its payer, a mark's to its payer", () => {
    const payer = key();
    const caller = key();
    expect(named(closeCarIx(caller, { address: car, payer }), "close_many_seat_match")).toMatchObject({ payer, match_state: car });
    const page = { index: 3, payer: key() };
    const closePage = named(closeSeatPageIx(caller, car, page), "close_seat_page");
    expect(closePage.seat_page.equals(seatPagePda(car, 3))).toBe(true);
    expect(closePage.payer.equals(page.payer)).toBe(true);
    const ana = key();
    const closeMark = named(closeSeatMarkIx(caller, car, ana, payer), "close_seat_mark");
    expect(closeMark.seat_mark.equals(seatMarkPda(car, ana))).toBe(true);
    expect(closeMark.payer.equals(payer)).toBe(true);
  });

  it("a page refund passes each taken seat's Account, and the Protections of one whose entry counted against an Entry Limit", () => {
    const [a, b, c] = [key(), key(), key()];
    const page = { index: 0, matchKey: car, payer: key(), seats: [seatOf({ index: 0, player: a }), seatOf({ index: 1, player: b, limitFrom: 5 }), seatOf({ index: 2, player: c, state: "empty", seated: false })] };
    const ix = refundSeatPageIx(key(), car, page);
    const rest = ix.keys.slice(spec("refund_many_seat_page").accounts.length).map((k) => k.pubkey.toBase58());
    expect(rest).toEqual([a, b, protections(b)].map((k) => k.toBase58()));
  });
});
