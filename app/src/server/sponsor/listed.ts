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

/**
 * Whether a Game's record is behind its program: the deploy slot moved (someone extended or upgraded the program) and
 * `refresh_listing` has not recorded it yet. Until it has, core opens, joins and settles nothing for the Game.
 */
export function buildIsBehind(recordData: Uint8Array, programData: Uint8Array): boolean {
  if (programData.length < 12) return false;
  const g = coder.decode("GameRecord", Buffer.from(recordData)) as { approved_slot: { toString(): string } };
  return BigInt(g.approved_slot.toString()) !== Buffer.from(programData).readBigUInt64LE(4);
}

/** Whether the record of the registered Game `game` is behind its program, read through `read`. False for a program with no record. */
export async function readBehind(read: (key: PublicKey) => Promise<{ owner: PublicKey; data: Uint8Array } | null>, game: PublicKey): Promise<boolean> {
  const [record, data] = await Promise.all(listingKeys(game).map(read));
  if (!record || !data || !record.owner.equals(CORE_ID)) return false;
  return buildIsBehind(record.data, data.data);
}

/** The accounts a Game's listing is read from: its `GameRecord` and its program's data account. */
export const listingKeys = (game: PublicKey): [PublicKey, PublicKey] => [gameRecordPda(game), programDataPda(game)];

/** Whether `game` is listed now, read through `read`. */
export async function readListed(read: (key: PublicKey) => Promise<{ owner: PublicKey; data: Uint8Array } | null>, game: PublicKey, nowS: number): Promise<boolean> {
  const [record, data] = await Promise.all(listingKeys(game).map(read));
  if (!record || !data || !record.owner.equals(CORE_ID)) return false;
  return gameIsListed(record.data, data.data, nowS);
}
