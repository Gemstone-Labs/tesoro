import type { AccountMeta, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { tournamentOpens } from "./core/ix";
import { configPda, tournamentPda } from "./core/pdas";
import { GRACE_MARGIN_SECS } from "./core/settle";
import { decodeConfig, decodeTournament } from "./core/state";
import { closeCarIx, closeSeatMarkIx, closeSeatPageIx, decodeCar, decodeSeatMark, decodeSeatPage, isOldGenerationMatch, placedRemaining, refundSeatPageIx, seatMarkPda, seatPagePda, type CarView, type SeatPageView, type SeatView } from "./many-seat";
import type { Reader } from "./tx-fit";

/**
 * What a many-seat car (Railcar) needs after its result, as the Player's page and the keeper's sweep both plan it: load the
 * car with its pages, pay back a refunding car page by page, and close what a finished car leaves behind. Every step is
 * permissionless. Nothing here moves Gemas but the refund: a placed car moved none (core burned the entries at the result).
 */

export interface LoadedCar {
  car: CarView;
  pages: SeatPageView[];
  /** Every seat of every page, in seat order. */
  seats: SeatView[];
}

/** The car at `address` with its seat pages, or null when gone or left by the previous core. */
export async function loadCar(read: Reader, address: PublicKey): Promise<LoadedCar | null> {
  const [info] = await read.many([address]);
  if (!info || isOldGenerationMatch(address, info)) return null;
  const car = decodeCar(address, info.data);
  const infos = car.pages === 0 ? [] : await read.many(Array.from({ length: car.pages }, (_, p) => seatPagePda(address, p)));
  const pages = infos.flatMap((i) => (i ? [decodeSeatPage(i.data)] : []));
  return { car, pages, seats: pages.flatMap((p) => p.seats) };
}

/** `refund_many_seat_page` for every page that still holds a taken seat of a refunding car. */
export const refundIxs = (caller: PublicKey, l: LoadedCar): TransactionInstruction[] =>
  l.car.stage === "refunding" ? l.pages.filter((p) => p.seats.some((s) => s.seated)).map((p) => refundSeatPageIx(caller, l.car.address, p)) : [];

/**
 * What a Closed car leaves behind, in the order it can be closed: each seat mark still there (a seat that stepped off before
 * departure closed its own), each page, then the car. A mark and a page close once the car is Closed or gone.
 */
export async function closeIxs(read: Reader, caller: PublicKey, l: LoadedCar): Promise<TransactionInstruction[]> {
  const taken = l.seats.filter((s) => s.state !== "empty");
  const marks = await read.many(taken.map((s) => seatMarkPda(l.car.address, s.player)));
  const ixs: TransactionInstruction[] = [];
  taken.forEach((s, i) => {
    const info = marks[i];
    if (info) ixs.push(closeSeatMarkIx(caller, l.car.address, s.player, decodeSeatMark(info.data).payer));
  });
  for (const p of l.pages) ixs.push(closeSeatPageIx(caller, l.car.address, p));
  if (l.car.stage === "closed") ixs.push(closeCarIx(caller, l.car));
  return ixs;
}

/**
 * What a placed car's `finalize` adds after the pages at `now` (unix seconds): the `open_tournament` steps to send first in the
 * same transaction when the Tournament stored at departure no longer takes TXP and the latest has not opened, and the
 * remaining accounts (`placedRemaining`). Core credits the departure Tournament while it takes TXP, else the latest; within
 * `GRACE_MARGIN_SECS` of the grace's end the transaction may land on either side, so both are passed.
 */
export async function placedAccountsFor(read: Reader, car: Pick<CarView, "tournament">, players: PublicKey[], payer: PublicKey, now: number): Promise<{ prefix: TransactionInstruction[]; remaining: AccountMeta[] }> {
  const [c] = await read.many([configPda()]);
  if (!c) throw new Error("Tesoro isn't set up on this network yet.");
  const config = decodeConfig(c.data);
  const [paired, latest] = await read.many([tournamentPda(car.tournament), tournamentPda(config.latestTournament)]);
  if (!paired || !latest) throw new Error("A Tournament of this car is missing.");
  const window = decodeTournament(paired.data);
  const graceEnds = window.end + window.sealGraceSecs;
  const opens = graceEnds - GRACE_MARGIN_SECS > now ? { ixs: [], latest: config.latestTournament } : tournamentOpens({ config, tournament: decodeTournament(latest.data) }, "takesTxp", payer, now + GRACE_MARGIN_SECS);
  const credited: bigint[] = [];
  if (now < graceEnds + GRACE_MARGIN_SECS) credited.push(window.n);
  if (now >= graceEnds - GRACE_MARGIN_SECS && opens.latest !== window.n) credited.push(opens.latest);
  return { prefix: opens.ixs, remaining: placedRemaining({ tournament: window.n, latest: opens.latest, players, credited }) };
}
