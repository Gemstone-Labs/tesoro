import { BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import type { PublicKey } from "@solana/web3.js";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { gameRecordPda, programDataPda } from "@/lib/chain/game-record";
import { CORE_ID } from "./rules";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);

/**
 * Whether a Game's `GameRecord` lists it now and the deployed build is the approved one (the same rule tesoro_core applies).
 * The anchor coder names decoded fields as the IDL does: snake_case.
 */
export function gameIsListed(recordData: Uint8Array, programData: Uint8Array, nowS: number): boolean {
  if (programData.length < 12) return false;
  const g = coder.decode("GameRecord", Buffer.from(recordData)) as { listed_until: { toString(): string }; approved_slot: { toString(): string } };
  const slot = Buffer.from(programData).readBigUInt64LE(4);
  return BigInt(g.listed_until.toString()) > BigInt(nowS) && BigInt(g.approved_slot.toString()) === slot;
}

/** The accounts a Game's listing is read from: its `GameRecord` and its program's data account. */
export const listingKeys = (game: PublicKey): [PublicKey, PublicKey] => [gameRecordPda(game), programDataPda(game)];

/** Whether `game` is listed now, read through `read`. */
export async function readListed(read: (key: PublicKey) => Promise<{ owner: PublicKey; data: Uint8Array } | null>, game: PublicKey, nowS: number): Promise<boolean> {
  const [record, data] = await Promise.all(listingKeys(game).map(read));
  if (!record || !data || !record.owner.equals(CORE_ID)) return false;
  return gameIsListed(record.data, data.data, nowS);
}
