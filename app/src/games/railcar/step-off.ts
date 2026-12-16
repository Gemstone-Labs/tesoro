/**
 * Stepping a Railcar seat off before departure: the page's step-off (the entry comes back at once and the seat and its mark
 * close). Reads only; the order of who signs is `step-off-send.ts`.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { decodeSeatMark, seatMarkPda, stepOffIx, type CarView, type SeatView } from "../../lib/chain/many-seat";
import type { Reader } from "../../lib/chain/tx-fit";

/** `step_off_many_seat_match` for a seat, naming the payer of its mark (who gets the mark's rent back). */
export async function stepOffFor(read: Reader, a: { caller: PublicKey; car: Pick<CarView, "address">; seat: SeatView }): Promise<TransactionInstruction> {
  const [mark] = await read.many([seatMarkPda(a.car.address, a.seat.player)]);
  if (!mark) throw new Error("Your seat could not be read. Try again.");
  return stepOffIx({ caller: a.caller, car: a.car.address, seat: a.seat, markPayer: decodeSeatMark(mark.data).payer });
}
