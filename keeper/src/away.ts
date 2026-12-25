import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { stepOffFor } from "../../app/src/games/railcar/step-off.ts";
import { isAwayAt } from "../../app/src/lib/chain/away-plan.ts";
import { protectionsPda } from "../../app/src/lib/chain/core/pdas.ts";
import { decodeCar, decodeSeatPage, seatPagePda, type SeatView } from "../../app/src/lib/chain/many-seat.ts";
import type { Reader } from "./reader.ts";

/**
 * The away job: an Open Match whose opener went on a Break or Self-Excluded is refunded for them. Core refuses its join
 * (`OpenerAway`) and lets anyone send `refund_match` with the opener's Protections among the remaining accounts (the
 * refund builder always passes it for an Open Match), which ends it as Cancelled and gives the entry back, to the Entry
 * Limit too. A paired Match plays out. The safety sweep runs this every 5 minutes for the Open Matches it read.
 *
 * Returns the addresses of the Matches to refund: one batched read of the openers' Protections.
 */
export async function awayOpeners(read: Reader, open: { address: PublicKey; opener?: PublicKey }[], now: number): Promise<Set<string>> {
  const rows = open.filter((m): m is { address: PublicKey; opener: PublicKey } => !!m.opener);
  const byOpener = new Map(rows.map((m) => [m.opener.toBase58(), m.opener]));
  const openers = [...byOpener.values()];
  const infos = await read.many(openers.map(protectionsPda));
  const away = new Set(openers.filter((_, i) => isAwayAt(infos[i]?.data, now)).map((k) => k.toBase58()));
  return new Set(rows.filter((m) => away.has(m.opener.toBase58())).map((m) => m.address.toBase58()));
}

/**
 * The same job for a Railcar car that is still boarding: a rider who went on a Break or Self-Excluded is stepped off, so the
 * car does not leave with them. Core lets anyone send `step_off_many_seat_match` for a rider who is away; the entry comes
 * back at once. A rider whose Break starts after departure rides on.
 */
export async function awayRiders(read: Reader, car: PublicKey, now: number): Promise<SeatView[]> {
  const [info] = await read.many([car]);
  if (!info) return [];
  const c = decodeCar(car, info.data);
  if (c.stage !== "boarding" || c.pages === 0) return [];
  const pages = await read.many(Array.from({ length: c.pages }, (_, i) => seatPagePda(car, i)));
  const seats = pages.flatMap((p) => (p ? decodeSeatPage(p.data).seats.filter((s) => s.seated) : []));
  const infos = await read.many(seats.map((s) => protectionsPda(s.player)));
  return seats.filter((_, i) => isAwayAt(infos[i]?.data, now));
}

/** Steps every away rider off `car`, one transaction each: one that fails does not keep the others aboard. */
export async function stepOffAway(read: Reader, caller: PublicKey, car: PublicKey, now: number, send: (seat: SeatView, ix: TransactionInstruction) => Promise<void>): Promise<void> {
  const failed: string[] = [];
  for (const seat of await awayRiders(read, car, now)) {
    try {
      await send(seat, await stepOffFor(read, { caller, car: { address: car }, seat }));
    } catch (e) {
      failed.push(`seat ${seat.index}: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 160)}`);
    }
  }
  if (failed.length) throw new Error(failed.join("; "));
}
