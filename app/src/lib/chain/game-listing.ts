import type { PublicKey } from "@solana/web3.js";
import { rdI64, rdU64 } from "./bytes";
import { gameRecordPda, programDataPda } from "./game-record";

/**
 * Whether a Game is listed right now, read before `open_match` so a Match that cannot start is never opened.
 * It mirrors `GameRecord::is_listed` of tesoro_core: `listed_until` is ahead of the clock and the program's deploy slot is
 * the one its record names (the recorded build). Only the bytes that decide it are read.
 *
 * A record that names another slot is behind the program: someone extended or upgraded it and `refresh_listing` has not
 * run yet. Until it does core opens and settles nothing for the Game; the keeper sends it within minutes.
 */

/** `listed_until` (i64) and `approved_slot` (u64), 145 bytes into a GameRecord (state.rs; checked against the IDL layout in the test). */
export const GAME_LISTING_SLICE = { offset: 145, length: 16 } as const;
/** The deploy slot of an upgradeable program: bytes 4..12 of its ProgramData. */
export const PROGRAM_DATA_SLICE = { offset: 4, length: 8 } as const;

export type Listing = "listed" | "unlisted" | "upgraded";

/** `record` and `programData` are the slices above; null when the account does not exist. */
export function listingFrom(record: Uint8Array | null, programData: Uint8Array | null, now: number): Listing {
  if (!record || !programData) return "unlisted";
  const listedUntil = rdI64(record, 0);
  if (listedUntil <= BigInt(now)) return "unlisted";
  const approvedSlot = rdU64(record, 8);
  const deploySlot = rdU64(programData, 0);
  return deploySlot === approvedSlot ? "listed" : "upgraded";
}

type SliceReader = {
  getAccountInfo(key: PublicKey, config: { dataSlice: { offset: number; length: number } }): Promise<{ data: Uint8Array } | null>;
};

export const GAME_UPDATING = "This Game is being updated and is not open for new Matches right now. Try again in a few minutes.";

/**
 * Throws a plain message when `game` cannot open a Match now; returns when it may be tried. A public Match needs a listing
 * in force; a `challenge` (private) only needs the Game to have a record.
 *
 * A record that is only behind its program (`upgraded`) is let through: the sponsor server sends `refresh_listing` before
 * it admits the entry, and answers `GAME_UPDATING` itself when that cannot go through. Refusing here would keep the
 * request from ever reaching that step.
 */
export async function assertGameListed(conn: SliceReader, game: PublicKey, now = Math.floor(Date.now() / 1000), challenge = false): Promise<void> {
  const [record, programData] = await Promise.all([
    conn.getAccountInfo(gameRecordPda(game), { dataSlice: GAME_LISTING_SLICE }),
    conn.getAccountInfo(programDataPda(game), { dataSlice: PROGRAM_DATA_SLICE }),
  ]);
  if (challenge) {
    if (!record || !programData) throw new Error("This Game isn't available right now.");
    return;
  }
  if (listingFrom(record?.data ?? null, programData?.data ?? null, now) === "unlisted") throw new Error("This Game isn't listed right now.");
}
