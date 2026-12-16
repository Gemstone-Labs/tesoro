/**
 * Addresses of tesoro_core's accounts. Every seed starts with "v2" (`programs/tesoro_core/src/state.rs`), so the program
 * at its old id never reads an account of the old economy as a new one.
 */
import { PublicKey } from "@solana/web3.js";
import coreIdl from "../idl/tesoro_core.json";

export const CORE_ID = new PublicKey(coreIdl.address);

const V2 = Buffer.from("v2");
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const pda = (...seeds: (string | Buffer | Uint8Array)[]) =>
  PublicKey.findProgramAddressSync([V2, ...seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : Buffer.from(s)))], CORE_ID)[0];

export const configPda = () => pda("config");
export const authorityPda = () => pda("authority");
export const usdoMintPda = () => pda("usdo");
export const reservePda = () => pda("reserve");
export const rolloverPda = () => pda("rollover");
export const sponsorPda = () => pda("sponsor");
export const inviteGatePda = () => pda("invite_gate");
/** A Player's Account: `["v2", "account", wallet]`. */
export const accountPda = (wallet: PublicKey) => pda("account", wallet.toBuffer());
export const protectionsPda = (account: PublicKey) => pda("protections", account.toBuffer());
export const profilePda = (account: PublicKey) => pda("profile", account.toBuffer());
export const gameRecordPda = (game: PublicKey) => pda("game", game.toBuffer());
/** A head-to-head Match: `["v2", "match", opener Account, n]`. */
export const matchPda = (opener: PublicKey, n: bigint) => pda("match", opener.toBuffer(), u64(n));
/** MatchState starts with discriminator, bump, rules version, then the opener and its u64 counter. */
export function matchPdaFromHead(data: Uint8Array): PublicKey | null {
  if (data.length < 51) return null;
  const opener = new PublicKey(data.subarray(11, 43));
  return matchPda(opener, new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(43, true));
}
/** Written when a Match closes: `["v2", "settled", match]`. */
export const receiptPda = (match: PublicKey) => pda("settled", match.toBuffer());
export const pairPda = (openerAccount: PublicKey, joinerAccount: PublicKey) => pda("pair", openerAccount.toBuffer(), joinerAccount.toBuffer());
export const tournamentPda = (n: bigint) => pda("tournament", u64(n));
export const poolPda = (n: bigint) => pda("pool", u64(n));
/** Which of a Tournament's 16 TXP shards counts an Account: the top four bits of its first byte. */
export const shardOf = (account: PublicKey) => account.toBytes()[0] >> 4;
export const shardPda = (n: bigint, k: number) => pda("tshard", u64(n), Buffer.from([k]));
/** An Account's TXP in Tournament `n` (the Account, not the wallet). */
export const txpRecordPda = (n: bigint, account: PublicKey) => pda("txp", u64(n), account.toBuffer());
