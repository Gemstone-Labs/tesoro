// Many-seat accounts as the app's decoders and the sponsor's seat-key check read them. The byte layouts follow
// programs/tesoro_core/src/state.rs (`SeatPage`, `SeatMark`) and ledger/many_seat.rs (`Seat`, 80 bytes). The keeper's Rust
// fixture file (keeper/fixtures/core-layouts.json) does not hold the v2 accounts yet; the bytes here are built by hand.
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { carNamesSeatKey } from "../../server/seat-keys";
import { CORE_PROGRAM_ID } from "./core-ix";
import { decodeSeatMark, decodeSeatPage, seatMarkPda, seatPagePda } from "./many-seat";

const key = () => Keypair.generate().publicKey;
const DISC = 8;

const markOf = (car: PublicKey, account: PublicKey, seat: number, payer = key()) => {
  const d = Buffer.alloc(DISC + 1 + 32 + 32 + 1 + 32);
  car.toBuffer().copy(d, DISC + 1);
  account.toBuffer().copy(d, DISC + 33);
  d[DISC + 65] = seat;
  payer.toBuffer().copy(d, DISC + 66);
  return d;
};
const pageOf = (car: PublicKey, index: number, seats: Record<number, { state: number; player: PublicKey; signer: PublicKey }>) => {
  const d = Buffer.alloc(DISC + 72 + 10 * 80);
  car.toBuffer().copy(d, DISC);
  d[DISC + 65] = index;
  for (const [i, s] of Object.entries(seats)) {
    const at = DISC + 72 + Number(i) * 80;
    d[at] = s.state;
    s.player.toBuffer().copy(d, at + 16);
    s.signer.toBuffer().copy(d, at + 48);
  }
  return d;
};

describe("the sponsor finds a seat's key in the car's own accounts", () => {
  const car = key();
  const ana = key();
  const anaKey = key();
  const read = (mark: Buffer | null, page: Buffer | null) => async (k: PublicKey) => {
    const data = k.equals(seatMarkPda(car, ana)) ? mark : k.equals(seatPagePda(car, 1)) ? page : null;
    return data ? { owner: CORE_PROGRAM_ID, data } : null;
  };
  const seated = pageOf(car, 1, { 2: { state: 1, player: ana, signer: anaKey } });

  it("through the Player's mark to the seat's page: that key and no other", async () => {
    const r = read(markOf(car, ana, 12), seated);
    expect(decodeSeatPage(seated).seats[2].signer.equals(anaKey)).toBe(true);
    expect(decodeSeatMark(markOf(car, ana, 12)).seat).toBe(12);
    expect(await carNamesSeatKey(r, car, ana, anaKey)).toBe(true);
    expect(await carNamesSeatKey(r, car, ana, key())).toBe(false);
    expect(await carNamesSeatKey(r, car, key(), anaKey)).toBe(false);
  });

  it("a seat that was refunded or stepped off no longer vouches for its key", async () => {
    const refunded = pageOf(car, 1, { 2: { state: 2, player: ana, signer: anaKey } });
    expect(await carNamesSeatKey(read(markOf(car, ana, 12), refunded), car, ana, anaKey)).toBe(false);
    expect(await carNamesSeatKey(read(null, seated), car, ana, anaKey)).toBe(false);
  });

  it("a mark of another car, or a page the program does not own, vouches for nothing", async () => {
    expect(await carNamesSeatKey(read(markOf(key(), ana, 12), seated), car, ana, anaKey)).toBe(false);
    const foreign = async (k: PublicKey) => ((await read(markOf(car, ana, 12), seated)(k)) ? { owner: key(), data: Buffer.alloc(0) } : null);
    expect(await carNamesSeatKey(foreign, car, ana, anaKey)).toBe(false);
  });
});
