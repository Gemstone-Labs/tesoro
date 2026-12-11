import "./polyfill";
import { SystemProgram, type PublicKey } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { getChain } from "./client";
import { MIN_SOL_LAMPORTS } from "./config";
import { coreIx } from "./core-ix";
import { GEMA } from "./core/money";
import { accountPda, protectionsPda } from "./core/pdas";
import { ensureSol as ensureDevnetSol, type GetToken } from "./demo-client";
import { CLUSTER } from "../cluster-settings";

/** On mainnet the Player pays their own fees: there is no faucet to top the wallet up. */
const ensureSol: typeof ensureDevnetSol = (...args) => (CLUSTER.yieldModel === "real" ? Promise.resolve() : ensureDevnetSol(...args));

type Setter = "set_entry_limit" | "set_break" | "set_self_exclusion";

/** One of the Account's Protections instructions; the owner pays for the Protections account on first use. */
function protectionsIx(setter: Setter, owner: PublicKey, args: Record<string, unknown>) {
  const account = accountPda(owner);
  return coreIx(
    setter,
    { owner_authority: owner, owner_account: account, protections: protectionsPda(account), system_program: SystemProgram.programId },
    args,
  );
}

/** `gemas`: the limit in whole Gemas (0 = none); the program counts it, like every entry, in base units. */
export const setEntryLimitIx = (owner: PublicKey, gemas: number | bigint) => protectionsIx("set_entry_limit", owner, { gemas: BigInt(gemas) * GEMA });
export const setBreakIx = (owner: PublicKey, days: number) => protectionsIx("set_break", owner, { days });
export const setSelfExclusionIx = (owner: PublicKey, months: number) => protectionsIx("set_self_exclusion", owner, { months });

async function send(signer: ChainSigner, getToken: GetToken, ix: ReturnType<typeof protectionsIx>): Promise<string> {
  await ensureSol(signer, getToken, MIN_SOL_LAMPORTS);
  return getChain().sendBase(signer, [ix]);
}

/** Sets the owner's Entry Limit in Gemas (0 = none): lower applies at once, higher (or none) 24 hours later. */
export const setEntryLimit = (signer: ChainSigner, getToken: GetToken, gemas: number) => send(signer, getToken, setEntryLimitIx(signer.publicKey, gemas));

/** Starts a Break (1 to 42 days) or lengthens the one running. It cannot be ended or shortened. */
export const startBreak = (signer: ChainSigner, getToken: GetToken, days: number) => send(signer, getToken, setBreakIx(signer.publicKey, days));

/** Starts a Self-Exclusion (6 to 60 months) or lengthens the one running. It cannot be ended or shortened. */
export const startSelfExclusion = (signer: ChainSigner, getToken: GetToken, months: number) => send(signer, getToken, setSelfExclusionIx(signer.publicKey, months));
