import anchor, { type Idl } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { configPda, decodeConfig, RAILCAR_PROGRAM_ID } from "../../app/src/games/railcar/chain.ts";
import { queueChoice } from "../../app/src/games/railcar/flow.ts";
import { CORE_ID, matchPda, receiptPda } from "../../app/src/lib/chain/core/pdas.ts";
import { boardingEnds, decodeCar, decodeSeatPage, MAX_SEAT_PAGES, seatPagePda } from "../../app/src/lib/chain/many-seat.ts";
import { loadCar } from "../../app/src/lib/chain/many-seat-plan.ts";
import type { Reader } from "../../app/src/lib/chain/tx-fit.ts";
import idl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import type { botRun, RideIdentity } from "./paid-bots.ts";

const coder = new anchor.BorshAccountsCoder(idl as unknown as Idl);

/** Predict the first Board with the same Queue rules as useRailcar. Persist this before clicking. */
export async function planRide(read: Reader, opener: PublicKey, next: bigint, now: number): Promise<RideIdentity> {
  const [info] = await read.many([configPda()]);
  if (!info?.owner.equals(RAILCAR_PROGRAM_ID)) throw new Error("Missing Railcar config");
  const config = decodeConfig(info.data);
  const loaded = config.boardingMatch.equals(PublicKey.default) ? null : await loadCar(read, config.boardingMatch);
  const boarding = loaded && { ...loaded, carNo: config.nextCar - 1n };
  const choice = queueChoice({ config, boarding, now, mine: false });
  const opening = choice.kind === "open";
  const match = opening ? matchPda(opener, next) : choice.car;
  const matchKey = opening ? `${opener}-${next}` : `${loaded!.car.opener}-${loaded!.car.n}`;
  return { carNo: String(choice.carNo), table: Number(choice.carNo % BigInt(config.tables)), match: match.toBase58(), matchKey };
}

/** Settlement proves the car finished. Only its seat pages prove which Accounts boarded it. */
export async function recoverRide(
  read: Reader, saved: RideIdentity, accounts: PublicKey[], n: bigint, now: number,
  boarding?: ReturnType<typeof botRun>["boarding"],
) {
  const match = new PublicKey(saved.match);
  const proof = JSON.stringify({ match: saved.match, carNo: saved.carNo, accounts: accounts.map(String) });
  const previous = boarding?.read();
  if (previous != null && previous !== proof) throw new Error("Boarding evidence belongs to a different ride");
  // One confirmed bank, even while the other four Board transactions are landing.
  const [receipt, record, configInfo, ...pageInfos] = await read.many([
    receiptPda(match), match, configPda(), ...Array.from({ length: MAX_SEAT_PAGES }, (_, i) => seatPagePda(match, i)),
  ]);
  if (receipt) {
    if (!receipt.owner.equals(CORE_ID) || !coder.decode("SettlementReceipt", receipt.data).match_key.equals(match)) {
      throw new Error("Unexpected Railcar receipt");
    }
    if (previous === proof) return { kind: "settled" } as const;
  }
  if (!record) {
    if (receipt) throw new Error("Cannot verify bot participation from a settlement receipt alone");
    throw new Error("Railcar boarding unconfirmed. Inspect the saved Match before retrying.");
  }
  if (!record.owner.equals(CORE_ID)) throw new Error("Unexpected Railcar Match owner");
  const car = decodeCar(match, record.data);
  const pages = pageInfos.slice(0, car.pages).flatMap((info, index) => {
    if (!info) return [];
    const page = decodeSeatPage(info.data);
    if (!info.owner.equals(CORE_ID) || page.index !== index || !page.matchKey.equals(match)) throw new Error("Unexpected Railcar seat page");
    return [page];
  });
  const seats = pages.flatMap(page => page.seats);
  if (!car.game.equals(RAILCAR_PROGRAM_ID) || !matchPda(car.opener, car.n).equals(match) ||
      saved.matchKey !== `${car.opener}-${car.n}` || (car.tournament !== 0n && car.tournament !== n)) {
    throw new Error("Unexpected Railcar Match");
  }
  const seated = accounts.map(account => seats.some(s => s.player.equals(account) && (s.seated || (receipt && s.state === "refunded"))));
  const allAboard = accounts.length === 5 && seated.every(Boolean);
  if (receipt && !allAboard) throw new Error("Cannot verify all five bots' participation in the settled ride");
  if (!receipt && (car.stage === "closed" || car.stage === "refunding")) throw new Error("Waiting for the Railcar settlement receipt");
  if (!receipt && (!seated[0] || pages.length !== car.pages || seats.filter(s => s.seated).length !== car.seated)) {
    throw new Error("Railcar seats unconfirmed. Inspect the saved Match before retrying.");
  }
  if (allAboard && previous == null) boarding?.save(proof);
  if (receipt) return { kind: "settled" } as const;
  if (previous && !allAboard) throw new Error("Previously confirmed seats missing. Refusing to board again.");
  if (seated.includes(false)) {
    if (!configInfo?.owner.equals(RAILCAR_PROGRAM_ID)) throw new Error("Missing Railcar config");
    const config = decodeConfig(configInfo.data);
    if (car.stage !== "boarding" || now >= boardingEnds(car) || !config.boardingMatch.equals(match) ||
        config.nextCar !== BigInt(saved.carNo) + 1n || car.maxSeats - car.seated < seated.filter(s => !s).length) {
      throw new Error("Saved car no longer takes these riders");
    }
  }
  return { kind: "resume", seated } as const;
}
