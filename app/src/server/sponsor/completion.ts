import { createHash } from "node:crypto";
import bs58 from "bs58";
import { PublicKey, VersionedTransaction, type Connection, type VersionedTransactionResponse, type TransactionInstruction } from "@solana/web3.js";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import type { ObservationStore } from "./observed-completion.ts";

const CORE = new PublicKey(coreIdl.address);
const coreIx = (name: string) => (coreIdl as { instructions: { name: string; accounts: { name: string }[] }[] }).instructions.find((i) => i.name === name)!;
/** The position of the account called `account` in tesoro_core's `instruction`, from the IDL. */
const slotOf = (instruction: string, account: string): number => {
  const at = coreIx(instruction).accounts.findIndex((a) => a.name === account);
  if (at < 0) throw new Error(`tesoro_core ${instruction} has no account ${account}`);
  return at;
};
export interface ReservationRef { key: string; generation: string }
/**
 * Where a held address comes from: a Match is `["v2", "match", opener Account, n]`, and the Core program only makes one when
 * `n` is the Account's `next_match`, which only goes up. So the address is absent while `next_match` is past `n` only after it
 * was created and closed, and it can never be made again.
 */
export interface HoldSeed { kind: "match"; account: string; n: string }
export interface CompletionInput {
  signature: string;
  raw: string;
  creates: string[];
  ensures: string[];
  closes: string[];
  reserve: string;
  /** Seeds of the created and ensured addresses, by address. */
  seeds?: Record<string, HoldSeed>;
}
export interface CompletionJournal extends Omit<CompletionInput, "closes" | "seeds"> {
  acquired: ReservationRef[];
  closes: ReservationRef[];
  state: "pending" | "succeeded" | "failed";
}
export interface CompletionStore {
  /** Atomically snapshot generations and acquire new reserves before any broadcast. False on a replay. */
  prepareCompletion(input: CompletionInput): Promise<boolean>;
  /** Terminal, idempotent and generation scoped. Only trusted callers with chain evidence may finish. */
  finishCompletion(signature: string, success: boolean, preflight?: boolean): Promise<void>;
  pendingCompletions(limit?: number): Promise<CompletionJournal[]>;
}

// Account roles in the deployed Core instruction interface, read from its IDL: the Match an entry makes or ensures, and the one a close ends.
const ROLES = [
  { name: "open_match", kind: "creates", slots: [slotOf("open_match", "match_state")] },
  { name: "join_match", kind: "ensures", slots: [slotOf("join_match", "match_state")] },
  { name: "close_match", kind: "closes", slots: [slotOf("close_match", "match_state")] },
] as const;
const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

export function completionEffects(ixs: (Pick<TransactionInstruction, "programId" | "keys"> & { data: Uint8Array })[]) {
  const result: { creates: string[]; ensures: string[]; closes: string[] } = { creates: [], ensures: [], closes: [] };
  for (const ix of ixs) {
    if (!ix.programId.equals(CORE)) continue;
    const role = (ROLES as readonly { name: string; kind: "creates" | "ensures" | "closes"; slots: readonly number[] }[]).find((r) => discriminator(r.name).equals(Buffer.from(ix.data).subarray(0, 8)));
    if (!role) continue;
    for (const slot of role.slots) {
      const key = ix.keys[slot]?.pubkey;
      if (!key) throw new Error(`Missing ${role.name} account ${slot}`);
      if (!key.equals(CORE)) result[role.kind].push(key.toBase58());
    }
  }
  return Object.fromEntries(Object.entries(result).map(([k, v]) => [k, [...new Set(v)]])) as typeof result;
}

export function completionInput(tx: VersionedTransaction, effects: ReturnType<typeof completionEffects>, reserve: bigint, seeds: Record<string, HoldSeed> = {}): CompletionInput {
  if (tx.signatures[0].every((b) => b === 0)) throw new Error("Persist only a signed sponsor transaction");
  return { signature: bs58.encode(tx.signatures[0]), raw: Buffer.from(tx.serialize()).toString("base64"), ...effects, reserve: reserve.toString(), seeds };
}

const u64At = (data: Uint8Array, at: number) => Buffer.from(data).readBigUInt64LE(at).toString();
/** `open_match(game, entry, n, private, asset)`: after the 8-byte discriminator come the Game (32 bytes) and the entry (8), then `n`. */
const OPEN_MATCH_N_AT = 8 + 32 + 8;

/** The seeds of what the instructions create. `join_match` only ensures a Match: its seed is read from the Match by `matchSeed`. */
export async function holdSeeds(
  ixs: (Pick<TransactionInstruction, "programId" | "keys"> & { data: Uint8Array })[],
  matchSeed: (match: string) => Promise<HoldSeed | null>,
): Promise<Record<string, HoldSeed>> {
  const out: Record<string, HoldSeed> = {};
  const open = { match: slotOf("open_match", "match_state"), account: slotOf("open_match", "player_account") };
  const join = slotOf("join_match", "match_state");
  for (const ix of ixs) {
    if (!ix.programId.equals(CORE)) continue;
    const head = Buffer.from(ix.data).subarray(0, 8);
    if (discriminator("open_match").equals(head)) {
      const address = ix.keys[open.match]?.pubkey, account = ix.keys[open.account]?.pubkey;
      if (!address || !account) throw new Error("Missing open_match account");
      out[address.toBase58()] = { kind: "match", account: account.toBase58(), n: u64At(ix.data, OPEN_MATCH_N_AT) };
    } else if (discriminator("join_match").equals(head)) {
      const match = ix.keys[join]?.pubkey.toBase58();
      const seed = match ? await matchSeed(match) : null;
      if (match && seed) out[match] = seed;
    }
  }
  return out;
}

export interface ClosureRef extends ReservationRef { seed: HoldSeed }
/** Holds whose address can show they were closed: absent while the Account's counter is past `seed.n`. */
export interface ClosureStore {
  /** The seeded holds in key order after `after` (null: from the start), at most `limit`. A read: each walk keeps its own cursor. */
  closurePage(after: string | null, limit?: number): Promise<ClosureRef[]>;
  /** Compare-and-delete by generation under the journal lock. False when the hold is gone or is a newer generation. */
  releaseClosed(ref: ReservationRef): Promise<boolean>;
}

export interface CompletionChain {
  getTransaction(signature: string, options: { commitment: "confirmed" | "finalized"; maxSupportedTransactionVersion: 0 }): Promise<VersionedTransactionResponse | null>;
  isBlockhashValid?: Connection["isBlockhashValid"];
  sendRawTransaction?: Connection["sendRawTransaction"];
}

export async function recoverCompletions(store: CompletionStore, chain: CompletionChain, limit = 20): Promise<number> {
  let done = 0;
  for (const journal of await store.pendingCompletions(limit)) done += Number(await reconcileCompletion(store, chain, journal));
  return done;
}

/** No account-absence sweep: only the saved transaction's finalized execution can retire its captured generations. */
export async function reconcileCompletion(store: CompletionStore, chain: CompletionChain, journal: CompletionJournal): Promise<boolean> {
  const tx = await chain.getTransaction(journal.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
  const saved = VersionedTransaction.deserialize(Buffer.from(journal.raw, "base64"));
  if (bs58.encode(saved.signatures[0]) !== journal.signature) throw new Error("Sponsor signature does not match saved transaction");
  if (!tx) {
    if (chain.isBlockhashValid && chain.sendRawTransaction && (await chain.isBlockhashValid(saved.message.recentBlockhash, { commitment: "finalized" })).value) {
      // A replay uses the identical signed bytes; it cannot charge twice or affect a later generation.
      await chain.sendRawTransaction(Buffer.from(journal.raw, "base64"), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 }).catch(() => undefined);
    }
    return false;
  }
  if (!tx.meta) return false;
  if (tx.transaction.signatures[0] !== journal.signature || !Buffer.from(saved.message.serialize()).equals(Buffer.from(tx.transaction.message.serialize()))) throw new Error("Sponsor confirmation does not match saved transaction");
  if (tx.meta.err) {
    await store.finishCompletion(journal.signature, false);
    return true;
  }
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
  const ixs = tx.transaction.message.compiledInstructions.map((ix) => ({
    programId: keys.get(ix.programIdIndex)!,
    keys: ix.accountKeyIndexes.map((i) => ({ pubkey: keys.get(i)!, isSigner: false, isWritable: true })),
    data: Buffer.from(ix.data),
  }));
  const closed = new Set(completionEffects(ixs).closes);
  for (const ref of journal.closes) {
    const index = Array.from({ length: keys.length }, (_, i) => i).find((i) => keys.get(i)?.toBase58() === ref.key);
    if (!closed.has(ref.key) || index === undefined || !(tx.meta.preBalances[index] > 0) || tx.meta.postBalances[index] !== 0) return false;
  }
  await store.finishCompletion(journal.signature, true);
  return true;
}

/** The same narrow RPC adapter is used by app and keeper; it never writes sponsor_hold directly. */
export function completionStore(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): CompletionStore & ObservationStore & ClosureStore {
  return {
    prepareCompletion: async (input) => Boolean(await rpc("sponsor_prepare_completion", { p_input: input })),
    finishCompletion: async (signature, success, preflight = false) => { await rpc("sponsor_finish_completion", { p_signature: signature, p_success: success, p_preflight: preflight }); },
    pendingCompletions: async (limit = 50) => await rpc("sponsor_pending_completions", { p_limit: limit }) as CompletionJournal[],
    claimReservations: async (limit = 3) => await rpc("sponsor_claim_reservations", { p_limit: limit }) as Awaited<ReturnType<ObservationStore["claimReservations"]>>,
    advanceReservation: async (ref, before) => { await rpc("sponsor_advance_reservation", { p_ref: ref, p_before: before }); },
    closurePage: async (after, limit = 50) => await rpc("sponsor_closure_page", { p_after: after, p_limit: limit }) as ClosureRef[],
    releaseClosed: async (ref) => Boolean(await rpc("sponsor_release_closed", { p_ref: ref })),
    releaseObservedCompletion: async (ref, signature) => Boolean(await rpc("sponsor_release_observed", { p_ref: ref, p_signature: signature })),
  };
}
