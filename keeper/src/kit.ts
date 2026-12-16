import { PublicKey } from "@solana/web3.js";
import { CORE_ID, gameRecordPda, matchPda, pairPda, receiptPda } from "../../app/src/lib/chain/core/pdas.ts";

export { CORE_ID };

/** tesoro_core's accounts are the app's (every seed starts with "v2"): one set of addresses for the page and the keeper. */
export const pda = (...seeds: (string | Uint8Array)[]): PublicKey =>
  PublicKey.findProgramAddressSync(
    ["v2", ...seeds].map((s) => (typeof s === "string" ? Buffer.from(s) : s)),
    CORE_ID,
  )[0];

export const keyOf = (bytes: ArrayLike<number> | PublicKey): PublicKey => (bytes instanceof PublicKey ? bytes : new PublicKey(Uint8Array.from(bytes)));

/** A Match is named by its opener's Account and the opener's counter value. */
export interface MatchRef {
  opener: PublicKey;
  n: bigint;
}

export const matchRefOf = (id: { opener: ArrayLike<number> | PublicKey; n: { toString(): string } }): MatchRef => ({ opener: keyOf(id.opener), n: BigInt(id.n.toString()) });

export const matchLabel = (m: MatchRef) => `${m.opener.toBase58().slice(0, 4)}…-${m.n}`;

export const matchAddress = (m: MatchRef) => matchPda(m.opener, m.n);
export const receiptAddress = receiptPda;
/** Anchor's event authority of tesoro_core: not a "v2" seed (`#[event_cpi]` fixes it). */
export const eventAuthority = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], CORE_ID)[0];
export const gameRecordOf = gameRecordPda;
export const pairAddress = pairPda;

export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
/** The ProgramData account of an upgradeable program. */
export const programDataOf = (program: PublicKey) => PublicKey.findProgramAddressSync([program.toBuffer()], BPF_LOADER_UPGRADEABLE)[0];
