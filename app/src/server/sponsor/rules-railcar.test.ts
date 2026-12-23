import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { matchPda } from "@/lib/chain/core/pdas";
import { accountPda } from "@/lib/chain/core/pdas";
import { closeCarIx, closeSeatMarkIx, closeSeatPageIx, joinSeatIx, refundCarIx, stepOffIx } from "@/lib/chain/many-seat";
import { RAILCAR_PROGRAM_ID, checkDepartureIx, finalizeIx, openCarIx, revealRideIx } from "@/games/railcar/chain";
import { openTournamentIx } from "@/lib/chain/core/ix";
import { RECEIPT_RENT, TXP_RECORD_RENT, TXP_SHARD_RENT, opensOrJoins, planTransaction, type Ix } from "./rules";
import { RAILCAR_ID } from "./rules-railcar";

const key = () => Keypair.generate().publicKey;
const relayer = key();
const player = key();
const account = accountPda(player);
let listed = true;
const ctx = { relayer, player, isGame: (p: PublicKey) => listed && p.equals(RAILCAR_ID) };
const plan = (ixs: (Ix | TransactionInstruction)[]) => planTransaction(ixs as Ix[], ctx);
const refused = (ixs: (Ix | TransactionInstruction)[], code: string) => expect(() => plan(ixs)).toThrowError(expect.objectContaining({ code }));

const config = (boarding = key()) => ({ operator: key(), tables: 2, nextCar: 8n, boardingMatch: boarding });
/** The app's own boarding builders, the relayer paying. */
const join = (car: PublicKey, by = player) => joinSeatIx({ payer: relayer, player: by, seatSigner: key(), car, game: RAILCAR_PROGRAM_ID, page: 0, entry: 1_000_000n });
const open = (n = 4n, by = player) => openCarIx({ payer: relayer, opener: by, config: config(), n });
const mine = (n = 4n) => matchPda(account, n);

describe("Railcar boarding on the relayer", () => {
  it("says which shapes open or join (what the entries switch closes): a boarding, and a car opened with nobody aboard; no finish step", () => {
    const car = key();
    expect([plan([join(car), checkDepartureIx(7n, car)]), plan([open(), join(mine()), checkDepartureIx(8n, mine())]), plan([open()]), plan([checkDepartureIx(7n, key()), open()])].map(opensOrJoins)).toEqual([true, true, true, true]);
    expect(opensOrJoins(plan([checkDepartureIx(7n, car)]))).toBe(false);
  });

  it("joins the boarding car with its departure check: an entry admission the Player signs, the relayer fronting the seat's rent", () => {
    const car = key();
    const p = plan([join(car), checkDepartureIx(7n, car)]);
    expect(p).toMatchObject({ kind: "core", names: ["join_many_seat_match", "check_departure"], class: "admission" });
    expect(p.signers.map((k) => k.toBase58())).toContain(player.toBase58());
    expect(p.obligations.map((k) => k.toBase58())).toEqual([car.toBase58()]);
    expect(p.spend.refundable).toBeGreaterThan(0n);
    expect(p.entries).toHaveLength(1);
    expect(p.entries[0]).toMatchObject({ name: "join_many_seat_match", entry: 1_000_000n });
    expect(p.seatSigners).toHaveLength(1);
  });

  it("opens the next car and boards it, and the 101st Player's full car leaves in the same transaction", () => {
    const p = plan([open(), join(mine()), checkDepartureIx(8n, mine())]);
    expect(p).toMatchObject({ names: ["open_car", "join_many_seat_match", "check_departure"], class: "admission", obligations: [] });
    const full = key();
    expect(plan([checkDepartureIx(7n, full), open(), join(mine()), checkDepartureIx(8n, mine())]).names).toHaveLength(4);
  });

  it("opens a car alone: an admission for the car's rent, no Gemas of the Player's", () => {
    const p = plan([open()]);
    expect(p).toMatchObject({ names: ["open_car"], class: "admission", noGemas: true, obligations: [] });
    expect(p.signers.map((k) => k.toBase58())).toEqual([player.toBase58()]);
    expect(plan([checkDepartureIx(7n, key()), open()]).names).toEqual(["check_departure", "open_car"]);
    refused([checkDepartureIx(8n, mine()), open()], "bad-shape");
    refused([open(4n, key())], "bad-signer");
  });

  it("refuses an open for a car the Player does not join, or someone else's", () => {
    refused([open(4n), join(mine(5n)), checkDepartureIx(8n, mine(5n))], "bad-shape");
    const other = key();
    refused([open(4n, other), join(mine()), checkDepartureIx(8n, mine())], "bad-signer");
    refused([join(key(), other), checkDepartureIx(7n, key())], "bad-signer");
  });

  it("refuses a departure check for another car than the one joined, and shapes that are not boarding", () => {
    refused([join(key()), checkDepartureIx(7n, key())], "bad-shape");
    refused([join(key())], "bad-shape");
    refused([checkDepartureIx(7n, key()), checkDepartureIx(8n, key())], "bad-shape");
  });

  it("refuses the relayer anywhere but the payer, and a changed flag or fixed account", () => {
    const o = open();
    o.keys[1] = { ...o.keys[1], pubkey: relayer };
    refused([o, join(mine()), checkDepartureIx(8n, mine())], "relayer-in-accounts");
    const flags = checkDepartureIx(7n, key());
    flags.keys[0] = { ...flags.keys[0], isWritable: true };
    refused([flags], "bad-flags");
    const record = checkDepartureIx(7n, key());
    record.keys[2] = { ...record.keys[2], pubkey: key() };
    refused([record], "bad-account");
  });

  it("pays nothing for a Railcar that is not Listed", () => {
    listed = false;
    try {
      refused([checkDepartureIx(7n, key())], "unknown-program");
    } finally {
      listed = true;
    }
  });
});

describe("Railcar's finish on the relayer", () => {
  const car = { carNo: 7n, table: 1, tesoroMatch: key(), payer: key() };

  it("the departure check alone: an exit that fronts nothing", () => {
    expect(plan([checkDepartureIx(7n, key())])).toMatchObject({ names: ["check_departure"], class: "exit", spend: { refundable: 0n, sunk: 0n } });
  });

  it("finalize with the relayer as caller: a Game step fronting the receipt and the TXP records, with every seat page of a 100-seat car", () => {
    const p = plan([finalizeIx(relayer, car, 10)]);
    expect(p).toMatchObject({ kind: "game", names: ["finalize"], class: "exit" });
    expect(p.spend.refundable).toBeGreaterThanOrEqual(RECEIPT_RENT);
    expect(p.obligations[0].equals(car.tesoroMatch)).toBe(true);
    refused([finalizeIx(key(), car, 1)], "bad-account");
    // The relayer paid the sponsored open_car, so the Car's rent comes back to it.
    expect(plan([finalizeIx(relayer, { ...car, payer: relayer }, 10)]).names).toEqual(["finalize"]);
    // pages, then three placed Players' TXP records and shards and the Tournament: still inside the bound
    const placed = Array.from({ length: 8 }, () => ({ pubkey: key(), isSigner: false, isWritable: true }));
    expect(plan([finalizeIx(relayer, car, 10, placed)]).names).toEqual(["finalize"]);
    // the worst case near a seal-grace edge: 10 pages, 2 Tournaments, and 3 places' records and shards in each of 2 Tournaments
    const edge = Array.from({ length: 2 + 3 * 2 * 2 }, () => ({ pubkey: key(), isSigner: false, isWritable: true }));
    expect(plan([finalizeIx(relayer, car, 10, edge)]).names).toEqual(["finalize"]);
    const tooMany = finalizeIx(relayer, car, 10, Array.from({ length: edge.length + 1 }, () => ({ pubkey: key(), isSigner: false, isWritable: true })));
    refused([tooMany], "bad-accounts");
    // the relayer fronts three places' TXP records and shards, not two
    expect(p.spend.refundable).toBe(RECEIPT_RENT + 3n * (TXP_RECORD_RENT + TXP_SHARD_RENT));
    const signing = finalizeIx(relayer, car, 10);
    signing.keys.push({ pubkey: key(), isSigner: true, isWritable: false });
    refused([signing], "bad-accounts");
  });

  it("a finalize may open up to three Tournaments first, and nothing else may precede it", () => {
    const open1 = openTournamentIx(1n, relayer, { usdoMint: key() });
    const p = plan([open1, finalizeIx(relayer, car, 1)]);
    expect(p).toMatchObject({ kind: "game", names: ["open_tournament", "finalize"], opens: [1n] });
    refused([checkDepartureIx(7n, key()), finalizeIx(relayer, car, 1)], "bad-shape");
    refused([open1, open1, open1, open1, finalizeIx(relayer, car, 1)], "bad-shape");
  });

  it("reveal_ride with the relayer as caller: an exit that only pays the fee", () => {
    const p = plan([revealRideIx(relayer, car, 10)]);
    expect(p).toMatchObject({ kind: "game", names: ["reveal_ride"], class: "exit", spend: { refundable: 0n, sunk: 0n } });
    expect(p.obligations[0].equals(car.tesoroMatch)).toBe(true);
    refused([revealRideIx(key(), car, 1)], "bad-account");
    const wrongCore = revealRideIx(relayer, car, 1);
    wrongCore.keys[4] = { ...wrongCore.keys[4], pubkey: key() };
    refused([wrongCore], "bad-account");
  });
});

describe("core's many-seat refunds and closes on the relayer", () => {
  const carView = { address: key(), game: RAILCAR_PROGRAM_ID, payer: relayer };

  it("a car's refund: the relayer calls and fronts the receipt, which comes back", () => {
    expect(plan([refundCarIx(relayer, carView)])).toMatchObject({ names: ["refund_many_seat_match"], class: "exit", spend: { refundable: RECEIPT_RENT } });
  });

  it("the closes of a finished car travel in order: marks, pages, then the car; and not the other way round", () => {
    const mark = closeSeatMarkIx(relayer, carView.address, key(), relayer);
    const page = closeSeatPageIx(relayer, carView.address, { index: 0, payer: relayer });
    const car = closeCarIx(relayer, carView);
    expect(plan([mark, mark, page, car]).names).toEqual(["close_seat_mark", "close_seat_mark", "close_seat_page", "close_many_seat_match"]);
    refused([car, page], "bad-shape");
    refused([page, mark], "bad-shape");
    refused([car, car], "bad-shape");
  });

  it("a step-off is the Player's own (the Player signs), the relayer only taking its rent back", () => {
    const seat = { index: 3, state: "seated" as const, seated: true, player: account, signer: player, limitFrom: 0 };
    const p = plan([stepOffIx({ caller: player, car: key(), seat, markPayer: relayer })]);
    expect(p).toMatchObject({ names: ["step_off_many_seat_match"], class: "exit", playerSigns: true });
  });
});
