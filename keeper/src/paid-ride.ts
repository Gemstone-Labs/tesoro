import anchor, { type Idl } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { configPda, decodeConfig, RAILCAR_PROGRAM_ID } from "../../app/src/games/railcar/chain.ts";
import { queueChoice } from "../../app/src/games/railcar/flow.ts";
import { CORE_ID, matchPda, receiptPda } from "../../app/src/lib/chain/core/pdas.ts";
import { boardingEnds } from "../../app/src/lib/chain/many-seat.ts";
import { loadCar } from "../../app/src/lib/chain/many-seat-plan.ts";
import type { Reader } from "../../app/src/lib/chain/tx-fit.ts";
import idl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import type { RideIdentity } from "./paid-bots.ts";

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

/** A receipt outlives the car and its pages. Missing or uncertain state never authorizes a new purchase. */
export async function recoverRide(read: Reader, saved: RideIdentity, accounts: PublicKey[], n: bigint, now: number) {
  const match = new PublicKey(saved.match);
  const [receipt] = await read.many([receiptPda(match)]);
  if (receipt) {
    if (!receipt.owner.equals(CORE_ID) || !coder.decode("SettlementReceipt", receipt.data).match_key.equals(match)) {
      throw new Error("Unexpected Railcar receipt");
    }
    return { kind: "settled" } as const;
  }
  const loaded = await loadCar(read, match);
  if (!loaded) throw new Error("Railcar boarding unconfirmed. Inspect the saved Match before retrying.");
  const { car, seats, pages } = loaded;
  if (!car.game.equals(RAILCAR_PROGRAM_ID) || saved.matchKey !== `${car.opener}-${car.n}` ||
      (car.tournament !== 0n && car.tournament !== n)) throw new Error("Unexpected Railcar Match");
  if (car.stage === "closed" || car.stage === "refunding") throw new Error("Waiting for the Railcar settlement receipt");
  const seated = accounts.map(account => seats.some(s => s.seated && s.player.equals(account)));
  if (!seated[0] || pages.length !== car.pages || seats.filter(s => s.seated).length !== car.seated) {
    throw new Error("Railcar seats unconfirmed. Inspect the saved Match before retrying.");
  }
  if (seated.includes(false)) {
    const [info] = await read.many([configPda()]);
    if (!info?.owner.equals(RAILCAR_PROGRAM_ID)) throw new Error("Missing Railcar config");
    const config = decodeConfig(info.data);
    if (car.stage !== "boarding" || now >= boardingEnds(car) || !config.boardingMatch.equals(match) ||
        config.nextCar !== BigInt(saved.carNo) + 1n || car.maxSeats - car.seated < seated.filter(s => !s).length) {
      throw new Error("Saved car no longer takes these riders");
    }
  }
  return { kind: "resume", seated } as const;
}
