/**
 * The Tournament's draw instructions (spec "The Tournament lifecycle", ticket 08's backup): sealing, the draw and its
 * answer windows, big and small prizes, the rollover and the closes. Every one but `exclude`, `void_big` and the KYC
 * co-signed `claim_big` is open to anyone, so the keeper, a page and a stranger build them the same way. Account lists come
 * from the IDL through `coreIx`.
 */
import { PublicKey, SystemProgram, type AccountMeta, type TransactionInstruction } from "@solana/web3.js";
import { coreIx } from "../core-ix";
import { u64 } from "../native";
import { CORE_ID, accountPda, authorityPda, configPda, poolPda, rolloverPda, shardPda, tournamentPda, txpRecordPda } from "./pdas";
import { ORAO_NETWORK_STATE } from "./orao";
import { TOKEN_PROGRAM_ID, ataOf, createAtaIdempotentIx } from "./token";
import { TXP_SHARDS } from "./tournament-state";

const V2 = Buffer.from("v2");

/** MagicBlock's VRF program; the scoped identity it signs callbacks with is `["identity", tesoro_core]` under it. */
export const VRF_PROGRAM_ID = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
export const vrfIdentity = () => PublicKey.findProgramAddressSync([Buffer.from("identity"), CORE_ID.toBuffer()], VRF_PROGRAM_ID)[0];
/** tesoro_core's own identity PDA, which signs its MagicBlock requests. */
const programIdentity = () => PublicKey.findProgramAddressSync([Buffer.from("identity")], CORE_ID)[0];
/** The address that names MagicBlock request `window` of a Tournament: `["drawreq", tournament, window]`. It never exists. */
export const drawRequestMarker = (tournament: PublicKey, window: bigint) => PublicKey.findProgramAddressSync([Buffer.from("drawreq"), tournament.toBuffer(), u64(window)], CORE_ID)[0];
/** One per person per Tournament: `["v2", "kyc", n, nullifier]`. */
export const kycClaimPda = (n: bigint, nullifier: Uint8Array) => PublicKey.findProgramAddressSync([V2, Buffer.from("kyc"), u64(n), Buffer.from(nullifier)], CORE_ID)[0];

const writable = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });

/** Records a `seal` batch carries at most: 18 with their shards fill a 1,232-byte transaction (ticket 03 (c)). */
export const SEAL_BATCH = 18;

/** Lays `records` (TXP record addresses with their TesoroAccounts) end to end; each one's shard rides along. */
export function sealIx(n: bigint, records: { address: PublicKey; account: PublicKey }[], shardOf: (account: PublicKey) => number): TransactionInstruction {
  const shards = [...new Set(records.map((r) => shardOf(r.account)))].sort((a, b) => a - b);
  return coreIx("seal", { tournament: tournamentPda(n) }, { n }, [...records.map((r) => writable(r.address)), ...shards.map((k) => writable(shardPda(n, k)))]);
}

/** Ends sealing: the 16 shard addresses in order. */
export const finishSealIx = (n: bigint): TransactionInstruction =>
  coreIx("finish_seal", { tournament: tournamentPda(n) }, { n }, Array.from({ length: TXP_SHARDS }, (_, k) => ({ pubkey: shardPda(n, k), isSigner: false, isWritable: false })));

/** Freezes and plans the prize money and starts the draw's clock; asks nobody. Send it alone. */
export const requestDrawIx = (n: bigint, rollover: PublicKey = rolloverPda()): TransactionInstruction =>
  coreIx(
    "request_draw",
    {
      config: configPda(),
      tournament: tournamentPda(n),
      previous: n > 1n ? tournamentPda(n - 1n) : null,
      pool: poolPda(n),
      rollover,
      authority: authorityPda(),
      token_program: TOKEN_PROGRAM_ID,
    },
    { n },
  );

/** Asks MagicBlock in the current window. `latestOrao`: the pending ORAO candidate's account, when the latest request is one. */
export const askMagicblockIx = (n: bigint, payer: PublicKey, maxLamports: bigint, latestOrao: PublicKey | null): TransactionInstruction =>
  coreIx("ask_magicblock", { payer, tournament: tournamentPda(n), latest_orao: latestOrao, program_identity: programIdentity() }, { n, max_lamports: maxLamports });

/** The ORAO window's request: commits the seed and ORAO's request account for it. */
export const commitOraoIx = (n: bigint, latestOrao: PublicKey | null): TransactionInstruction => coreIx("commit_orao", { tournament: tournamentPda(n), latest_orao: latestOrao }, { n });

/** Creates ORAO's request for the committed seed; `treasury` is the SOL treasury ORAO's network state names. */
export const askOraoIx = (n: bigint, payer: PublicKey, request: PublicKey, treasury: PublicKey, maxLamports: bigint): TransactionInstruction =>
  coreIx("ask_orao", { payer, tournament: tournamentPda(n), network_state: ORAO_NETWORK_STATE, treasury, request }, { n, max_lamports: maxLamports });

/** ORAO's answer to the latest candidate draws. */
export const drawFromOraoIx = (n: bigint, request: PublicKey): TransactionInstruction => coreIx("draw_from_orao", { tournament: tournamentPda(n), request }, { n });

/** MagicBlock's answer (sent by its VRF program; tests forge it with the scoped identity). */
export const drawCallbackIx = (n: bigint, window: bigint, randomness: Uint8Array): TransactionInstruction => {
  const tournament = tournamentPda(n);
  return coreIx("draw_callback", { vrf_program_identity: vrfIdentity(), tournament, request: drawRequestMarker(tournament, window) }, { randomness: Array.from(randomness) });
};

/** Resolves big prize `prize` (0 grand) with the record covering its point; `record` null for a prize with no money. */
export const resolveBigIx = (n: bigint, prize: number, record: PublicKey | null): TransactionInstruction => coreIx("resolve_big", { tournament: tournamentPda(n), record }, { n, prize });

/**
 * Pays small prize `prize` to the wallet behind `record`: `[create the wallet's USDO account if missing, pay_small]`, the
 * caller paying that account's rent. An excluded record pays the Rollover and needs no USDO account.
 */
export function paySmallIxs(o: { n: bigint; prize: number; record: PublicKey; account: PublicKey; wallet: PublicKey; excluded: boolean; usdoMint: PublicKey; payer: PublicKey; rollover?: PublicKey }): TransactionInstruction[] {
  const recipient = o.excluded ? null : ataOf(o.wallet, o.usdoMint);
  const pay = coreIx(
    "pay_small",
    {
      config: configPda(),
      tournament: tournamentPda(o.n),
      record: o.record,
      account: o.account,
      pool: poolPda(o.n),
      recipient,
      rollover: o.rollover ?? rolloverPda(),
      authority: authorityPda(),
      token_program: TOKEN_PROGRAM_ID,
    },
    { n: o.n, prize: o.prize },
  );
  return o.excluded ? [pay] : [createAtaIdempotentIx(o.payer, o.wallet, o.usdoMint), pay];
}

const poolMoves = (n: bigint, rollover: PublicKey) => ({ config: configPda(), tournament: tournamentPda(n), pool: poolPda(n), rollover, authority: authorityPda(), token_program: TOKEN_PROGRAM_ID });

/** After the claim window: everything left in the Pool goes to the Rollover. */
export const rollOverIx = (n: bigint, rollover: PublicKey = rolloverPda()): TransactionInstruction => coreIx("roll_over", poolMoves(n, rollover), { n });

/** Once rolled over: closes the Pool (rent to `payer`, who opened the Tournament) and leaves a tombstone. */
export const closeTournamentIx = (n: bigint, payer: PublicKey, rollover: PublicKey = rolloverPda()): TransactionInstruction => coreIx("close_tournament", { payer, ...poolMoves(n, rollover) }, { n });

/** Once closed: a TXP record's rent back to whoever paid it. */
export const closeRecordIx = (n: bigint, record: PublicKey, payer: PublicKey): TransactionInstruction => coreIx("close_record", { payer, tournament: tournamentPda(n), record }, { n });

export const closeShardIx = (n: bigint, k: number, payer: PublicKey): TransactionInstruction => coreIx("close_shard", { payer, tournament: tournamentPda(n), shard: shardPda(n, k) }, { n, k });

/** Admin, during review. */
export const excludeIx = (n: bigint, admin: PublicKey, account: PublicKey): TransactionInstruction =>
  coreIx("exclude", { admin, config: configPda(), tournament: tournamentPda(n), record: txpRecordPda(n, account) }, { n });

export interface ClaimBigArgs {
  n: bigint;
  prize: number;
  wallet: PublicKey;
  /** The ID-check key; it co-signs the transaction. */
  kyc: PublicKey;
  /** Pays the claim record's rent and the USDO account's when missing. */
  payer: PublicKey;
  nullifier: Uint8Array;
  /** Unix seconds; the claim fails after it. */
  expiry: number;
  usdoMint: PublicKey;
}

/** `[create the wallet's USDO account if missing, claim_big]`: signed by the payer, the winner's wallet and the KYC key. */
export function claimBigIxs(a: ClaimBigArgs): TransactionInstruction[] {
  const claim = coreIx(
    "claim_big",
    {
      payer: a.payer,
      wallet: a.wallet,
      kyc: a.kyc,
      config: configPda(),
      tournament: tournamentPda(a.n),
      account: accountPda(a.wallet),
      kyc_claim: kycClaimPda(a.n, a.nullifier),
      pool: poolPda(a.n),
      recipient: ataOf(a.wallet, a.usdoMint),
      authority: authorityPda(),
      token_program: TOKEN_PROGRAM_ID,
      system_program: SystemProgram.programId,
    },
    { n: a.n, prize: a.prize, nullifier: Array.from(a.nullifier), expiry: BigInt(a.expiry) },
  );
  return [createAtaIdempotentIx(a.payer, a.wallet, a.usdoMint), claim];
}
