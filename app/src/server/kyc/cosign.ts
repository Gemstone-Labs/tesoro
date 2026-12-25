import { BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { CORE_ID, usdoMintPda } from "../../lib/chain/core/pdas";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "../../lib/chain/core/token";
import { claimBigIxs } from "../../lib/chain/core/tournament-ix";
import { DemoHttpError } from "../request-auth";
import { nullifierOf } from "./nullifier";
import type { KycStore } from "./store";

/** How far ahead a claim's `expiry` may be when the KYC key signs it. */
export const MAX_EXPIRY_SECS = 15 * 60;

const coder = new BorshInstructionCoder(coreIdl as Idl);

export interface CosignDeps {
  /** The ID-check key (Config `kyc_authority`). It should hold no SOL; it signs read-only, so it can never be debited. */
  kyc: Keypair;
  /** The ID check running now: only identities it verified can claim (never a test identity on another provider). */
  provider: { name: string } | null;
  /** The secret new nullifiers are keyed with. */
  nullifierSecret: Uint8Array;
  store: KycStore;
  /**
   * No ID check (the test network): every wallet counts as its own person, so a winner claims without a check. Set from the
   * cluster, never from env: on mainnet the check always runs.
   */
  skipIdCheck?: boolean;
  /** Throws unless the server's cluster is named and its RPC is on that network. Asked before a nullifier is issued or a claim signed. */
  confirmNetwork(): Promise<void>;
  /** The KYC key's balance in lamports: a warning when it holds any. */
  kycBalance(): Promise<number>;
  now(): number;
}

type NullifierDeps = Pick<CosignDeps, "provider" | "nullifierSecret" | "store" | "skipIdCheck">;

/** The provider name the nullifiers of unchecked wallets are kept under (the test network). */
export const NO_ID_CHECK = "no-id-check";

/** The nullifier (hex) of the person verified for `wallet` in Tournament `n`, as first issued. */
async function personNullifier(deps: NullifierDeps, wallet: string, n: bigint): Promise<string> {
  if (deps.skipIdCheck) {
    const person = `wallet:${wallet}`;
    return deps.store.nullifier(NO_ID_CHECK, person, n, Buffer.from(nullifierOf(deps.nullifierSecret, person, n)).toString("hex"));
  }
  if (!deps.provider) throw new DemoHttpError(503, "kyc-off", "The ID check is not available yet.");
  const person = await deps.store.identity(wallet, deps.provider.name);
  if (!person) throw new DemoHttpError(403, "not-verified", "Pass the ID check first.");
  const fresh = Buffer.from(nullifierOf(deps.nullifierSecret, person, n)).toString("hex");
  return deps.store.nullifier(deps.provider.name, person, n, fresh);
}

const refuse = (code: string, message: string): never => {
  throw new DemoHttpError(400, code, message);
};

const sameKeys = (a: TransactionInstruction, b: TransactionInstruction) =>
  a.programId.equals(b.programId) && a.keys.length === b.keys.length && a.keys.every((k, i) => k.pubkey.equals(b.keys[i].pubkey)) && Buffer.from(a.data).equals(Buffer.from(b.data));

export interface CheckedClaim {
  n: bigint;
  prize: number;
  wallet: PublicKey;
  payer: PublicKey;
  expiry: number;
}

/**
 * The checks before the KYC key signs a transaction (ticket 07 b2). As a raw transaction signer the key authorises
 * everything placed in the transaction, so it signs only this shape: no address lookup tables (every account is in
 * view); the key a read-only signer (never the fee payer, never debited); compute-budget limit and price at most once
 * each; at most one idempotent creation of the winner's USDO account; and exactly one `claim_big`, byte for byte the
 * one rebuilt for the wallet's verified person with this server's nullifier, expiring within `MAX_EXPIRY_SECS`.
 */
export async function checkClaimTransaction(deps: NullifierDeps & Pick<CosignDeps, "kyc" | "now">, tx: VersionedTransaction): Promise<CheckedClaim> {
  const msg = tx.message;
  if (msg.addressTableLookups.length) refuse("lookup-tables", "The claim cannot use address lookup tables.");
  const keys = msg.staticAccountKeys;
  const k = keys.findIndex((x) => x.equals(deps.kyc.publicKey));
  const { numRequiredSignatures: signed, numReadonlySignedAccounts: readonlySigned } = msg.header;
  if (k < 0 || k >= signed) refuse("not-for-kyc", "This transaction does not ask for the ID-check signature.");
  if (k < signed - readonlySigned) refuse("kyc-writable", "The ID-check key can only be a read-only signer.");

  const ixs = TransactionMessage.decompile(msg).instructions;
  const budget = new Set<number>();
  let ata: TransactionInstruction | null = null;
  let claim: TransactionInstruction | null = null;
  for (const ix of ixs) {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) {
      const kind = ix.data[0];
      const ok = ix.keys.length === 0 && ((kind === 2 && ix.data.length === 5) || (kind === 3 && ix.data.length === 9));
      if (!ok || budget.has(kind)) refuse("other-instruction", "Only a compute limit and a compute price may go with the claim.");
      budget.add(kind);
    } else if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      if (ata) refuse("other-instruction", "Only one USDO account may be created with the claim.");
      ata = ix;
    } else if (ix.programId.equals(CORE_ID)) {
      if (claim) refuse("other-instruction", "Only one claim per transaction.");
      claim = ix;
    } else {
      refuse("other-instruction", "The claim transaction holds an instruction the ID check does not sign.");
    }
  }
  if (!claim) return refuse("no-claim", "This transaction claims no prize.");

  let decoded;
  try {
    decoded = coder.decode(Buffer.from(claim.data));
  } catch {
    decoded = null;
  }
  if (!decoded || decoded.name !== "claim_big") return refuse("other-instruction", "The ID check signs only a big-prize claim.");
  const args = decoded.data as { n: { toString(): string }; prize: number; nullifier: number[]; expiry: { toString(): string } };
  const n = BigInt(args.n.toString());
  const expiry = Number(args.expiry.toString());
  const [payer, wallet] = [claim.keys[0]?.pubkey, claim.keys[1]?.pubkey];
  if (!payer || !wallet) return refuse("malformed", "Malformed claim.");
  if (payer.equals(deps.kyc.publicKey) || keys[0].equals(deps.kyc.publicKey)) refuse("kyc-pays", "The ID-check key pays for nothing.");
  const now = deps.now();
  if (expiry <= now || expiry > now + MAX_EXPIRY_SECS) refuse("expiry", `The claim must expire within ${MAX_EXPIRY_SECS / 60} minutes.`);

  const nullifier = Buffer.from(await personNullifier(deps, wallet.toBase58(), n), "hex");
  if (!Buffer.from(args.nullifier).equals(nullifier)) refuse("nullifier", "The claim does not carry this person's nullifier.");

  const [expectedAta, expectedClaim] = claimBigIxs({ n, prize: args.prize, wallet, kyc: deps.kyc.publicKey, payer, nullifier, expiry, usdoMint: usdoMintPda() });
  if (!sameKeys(claim, expectedClaim)) refuse("claim-accounts", "The claim names accounts other than the winner's own.");
  if (ata && !sameKeys(ata, expectedAta)) refuse("other-instruction", "Only the winner's own USDO account may be created with the claim.");
  return { n, prize: args.prize, wallet, payer, expiry };
}

/** Checks a claim transaction (base64), then adds the KYC key's signature. Other signatures in it are kept. */
export async function cosignClaim(deps: CosignDeps, txBase64: string): Promise<{ tx: string; claim: CheckedClaim }> {
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(txBase64, "base64"));
  } catch {
    return refuse("malformed", "That is not a transaction.");
  }
  await deps.confirmNetwork();
  const claim = await checkClaimTransaction(deps, tx);
  // Anyone can send it lamports, so a balance never blocks claims: it signs read-only and pays nothing (checked above).
  if ((await deps.kycBalance().catch(() => 0)) > 0) console.warn(`kyc: the ID-check key ${deps.kyc.publicKey.toBase58()} holds SOL; it should hold none`);
  tx.sign([deps.kyc]);
  return { tx: Buffer.from(tx.serialize()).toString("base64"), claim };
}

/** What a winner's client needs to build the claim: this person's nullifier for Tournament `n` and an expiry. */
export async function prepareClaim(deps: NullifierDeps & Pick<CosignDeps, "kyc" | "now" | "confirmNetwork">, wallet: string, n: bigint): Promise<{ nullifier: string; expiry: number; kyc: string }> {
  await deps.confirmNetwork();
  return { nullifier: await personNullifier(deps, wallet, n), expiry: deps.now() + MAX_EXPIRY_SECS - 60, kyc: deps.kyc.publicKey.toBase58() };
}
