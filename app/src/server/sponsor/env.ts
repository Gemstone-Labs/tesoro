import "server-only";
import { entriesClosed } from "./entries-switch";
import { purchasesClosed } from "./purchases-switch";
import { createHash } from "node:crypto";
import { BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { AddressLookupTableAccount, Connection, Keypair, PublicKey } from "@solana/web3.js";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { BRAND } from "@/lib/brand";
import { BASE_RPC, relayerKey } from "../demo-advance";
import { alertRecipients } from "../notify/alert";
import { senderFromEnv } from "../notify/sender";
import { ageStore } from "../age/env";
import { presenceStore } from "../presence/supabase-store";
import { DemoHttpError } from "../request-auth";
import { DEFAULT_LIMITS, type Limits } from "./policy";
import { readBehind, readListed } from "./listed";
import { buildRecorder } from "./record-build";
import { sponsorPda } from "@/lib/chain/core/pdas";
import { Sponsor, type ChainReads } from "./service";
import { inviteKeypair } from "../invite/key";
import { supabaseInviteStore } from "../invite/supabase-store";
import { MemoryUsageStore, type UsageStore } from "./store";
import { supabaseUsageStore } from "./supabase-store";
import { sendConfirmed } from "./chain-send";
import { Assigner, MemoryLeaseStore } from "./assign";
import type { GameId } from "@/lib/mock/types";
import { readAssignedTable, tableConfigAddress, tableGenerationOf } from "./assign-ix";
import { matchAddressOf } from "@/lib/chain/match-id";
import { supabaseClaimTable, supabaseLeaseStore, supabasePoolTables } from "./table-pool";
import { openConnection } from "@/lib/chain/connection";

const LAMPORTS = 1_000_000_000n;
const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);

function chainReads(conn: Connection): ChainReads {
  return {
    getTransaction: (signature, opts) => conn.getTransaction(signature, opts),
    isBlockhashValid: (blockhash, opts) => conn.isBlockhashValid(blockhash, opts),
    sendRawTransaction: (raw, opts) => conn.sendRawTransaction(raw, opts),
    balance: async (k) => BigInt(await conn.getBalance(k, "confirmed")),
    rent: async (bytes) => BigInt(await conn.getMinimumBalanceForRentExemption(bytes, "confirmed")),
    account: async (k) => {
      const a = await conn.getAccountInfo(k, "confirmed");
      return a ? { owner: a.owner, data: a.data } : null;
    },
    accounts: async (keys) => {
      const got: Awaited<ReturnType<NonNullable<ChainReads["accounts"]>>> = [];
      for (let i = 0; i < keys.length; i += 100) got.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")).map((a) => (a ? { owner: a.owner, data: a.data } : null)));
      return got;
    },
    // One call, so the address of a Match and its opener Account come from the same slot.
    accountsTogether: async (keys) => (await conn.getMultipleAccountsInfo(keys, "finalized")).map((a) => (a ? { owner: a.owner, data: a.data } : null)),
    latestBlockhash: () => conn.getLatestBlockhash("confirmed"),
    getEpochInfo: (commitment) => conn.getEpochInfo(commitment),
    getSignatureStatuses: (signatures, config) => conn.getSignatureStatuses(signatures, config),
    simulate: async (tx, watch) => {
      const r = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [watch.toBase58()] } });
      const lamports = r.value.accounts?.[0]?.lamports;
      return { err: r.value.err, lamports: lamports === undefined ? null : BigInt(lamports) };
    },
    send: (raw, o) => sendConfirmed(conn, raw, o),
  };
}

/** Limits from TESORO_SPONSOR_LIMITS (JSON, only the fields to change; lamport fields as strings). */
function limitsFromEnv(raw = process.env.TESORO_SPONSOR_LIMITS): Limits {
  if (!raw) return DEFAULT_LIMITS;
  const o = JSON.parse(raw) as Record<string, number | string>;
  const out: Record<string, unknown> = { ...DEFAULT_LIMITS };
  for (const [k, v] of Object.entries(o)) {
    if (!(k in DEFAULT_LIMITS)) throw new Error(`TESORO_SPONSOR_LIMITS: unknown field ${k}`);
    out[k] = typeof (DEFAULT_LIMITS as unknown as Record<string, unknown>)[k] === "bigint" ? BigInt(v) : Number(v);
  }
  return out as unknown as Limits;
}

const ttl = <T,>(ms: number, f: () => Promise<T>) => {
  let at = 0;
  let v: T;
  return async () => {
    if (Date.now() - at > ms) {
      v = await f();
      at = Date.now();
    }
    return v;
  };
};

let instance: Sponsor | null = null;

/** The production wiring: the relayer key, the RPC, Postgres counters, Resend for the low-balance email. */
export function sponsor(): Sponsor {
  if (instance) return instance;
  const relayer = relayerKey();
  const conn = openConnection(BASE_RPC);
  const chain = chainReads(conn);
  const store: UsageStore = process.env.SUPABASE_URL ? supabaseUsageStore : process.env.NODE_ENV === "production" ? failClosed() : new MemoryUsageStore();
  const macKey = process.env.TESORO_SPONSOR_MAC_SECRET
    ? Buffer.from(process.env.TESORO_SPONSOR_MAC_SECRET)
    : createHash("sha256").update(relayer.secretKey).update("tesoro-sponsor-mac-v1").digest();
  const tables = (process.env.TESORO_SPONSOR_LOOKUP_TABLES ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => new PublicKey(s));
  const lookupTables = ttl(5 * 60_000, async () => {
    const got = await Promise.all(tables.map((t) => conn.getAddressLookupTable(t).then((r) => r.value)));
    return got.filter((t): t is AddressLookupTableAccount => !!t);
  });
  const onChainPaused = ttl(15_000, async () => {
    const a = await chain.account(sponsorPda());
    if (!a) return true;
    const s = coder.decode("SponsorState", Buffer.from(a.data)) as { relayer: PublicKey; paused: boolean };
    return s.paused || !s.relayer.equals(relayer.publicKey);
  });
  instance = new Sponsor({
    relayer,
    macKey,
    store,
    limits: limitsFromEnv(),
    chain,
    isListed: (program, read = chain.account) => readListed(read, program, Math.floor(Date.now() / 1000)),
    build: { behind: (program, read = chain.account) => readBehind(read, program), record: buildRecorder(relayer, chain) },
    lookupTables,
    paused: async () => process.env.TESORO_SPONSOR_PAUSED === "1" || (await onChainPaused()),
    closed: () => entriesClosed(),
    purchasesClosed: () => purchasesClosed(),
    lowBalance: BigInt(Math.round(Number(process.env.TESORO_SPONSOR_LOW_SOL ?? "2") * 1e9)),
    alertLowBalance: async (balance) => {
      const sender = senderFromEnv();
      const to = alertRecipients(process.env.ALERT_EMAILS);
      if (!sender || !to.length) throw new Error("no sender or ALERT_EMAILS for the low-balance email");
      const sol = Number(balance) / Number(LAMPORTS);
      await Promise.all(to.map((addr) => sender.send({ to: addr, subject: `[${BRAND.name} alert] Relayer balance is low`, text: `The relayer ${relayer.publicKey.toBase58()} holds ${sol.toFixed(3)} SOL. Free transactions stop for new entries when the balance reaches the floor plus what is held for finishing Matches. Top it up.` })));
    },
    // A sponsored new Account while the Invite gate is on is co-signed with the Invite key, for a wallet that redeemed an Invite.
    invite: inviteFromEnv(),
    assigner: assignerFromEnv(),
    presence: presenceStore,
    ageConfirmed: async (authority) => (await ageStore().get(authority)) !== null,
    alertOnboarding: async (used, max) => {
      const sender = senderFromEnv();
      const to = alertRecipients(process.env.ALERT_EMAILS);
      if (!sender || !to.length) throw new Error("no sender or ALERT_EMAILS for the onboarding email");
      await Promise.all(to.map((addr) => sender.send({ to: addr, subject: `[${BRAND.name} alert] Free new Accounts are filling up`, text: `${used} of today's ${max} free new Accounts are used. Past ${max} new Players pay for their own Account until tomorrow. Raise TESORO_SPONSOR_LIMITS onboardPerDay if this is real traffic, or look for abuse.` })));
    },
    now: () => Date.now(),
  });
  return instance;
}

/**
 * Joins arrive with their table assigned when TESORO_TABLE_OPERATOR_SECRET_KEY holds the Table operator of the Games (base58 or
 * a JSON byte array): the key `set_config` named as `TableConfig.operator`, which is the keeper's key unless that was changed.
 * Tables come from the pool in Supabase (`table_pool`, kept by the server and repaired by the keeper), so without Supabase there is nothing to assign from.
 */
/** Each Game's current table generation, read from its `TableConfig` and kept for 30 s (it changes only with a program upgrade). */
function tableGeneration(): (game: GameId) => Promise<number> {
  const conn = openConnection(BASE_RPC);
  const reads = new Map<GameId, () => Promise<number>>();
  return (game) => {
    let read = reads.get(game);
    if (!read) {
      read = ttl(30_000, async () => {
        const account = await conn.getAccountInfo(tableConfigAddress(game));
        if (!account) throw new Error(`${game} has no table settings`);
        return tableGenerationOf(account.data);
      });
      reads.set(game, read);
    }
    return read();
  };
}

function assignerFromEnv(): Assigner | undefined {
  if (!process.env.TESORO_TABLE_OPERATOR_SECRET_KEY) return undefined;
  const hosted = !!process.env.SUPABASE_URL;
  const conn = openConnection(BASE_RPC);
  return new Assigner({
    operator: inviteKeypair(process.env.TESORO_TABLE_OPERATOR_SECRET_KEY, "TESORO_TABLE_OPERATOR_SECRET_KEY"),
    leases: hosted ? supabaseLeaseStore : new MemoryLeaseStore(),
    tables: async (game) => (hosted ? supabasePoolTables(game) : []),
    generation: tableGeneration(),
    assigned: async (game, matchKey) => {
      const match = matchAddressOf(matchKey);
      return match && readAssignedTable((k) => conn.getAccountInfo(k, "confirmed"), game, match);
    },
    claim: hosted ? supabaseClaimTable : undefined,
    now: () => Date.now(),
  });
}

function inviteFromEnv(): { key: Keypair; redeemed(authority: string): Promise<boolean> } | undefined {
  if (!process.env.INVITE_SECRET_KEY) return undefined;
  return { key: inviteKeypair(process.env.INVITE_SECRET_KEY), redeemed: (authority) => supabaseInviteStore.redeemedBy(authority) };
}

/** No shared counters in production means no limits: refuse everything rather than sponsor without them. */
function failClosed(): UsageStore {
  const refuse = async () => {
    throw new DemoHttpError(503, "not-configured", "Free transactions are not configured on this server.");
  };
  return { take: refuse, refund: refuse, add: refuse, used: refuse, held: refuse, admit: refuse, prepareCompletion: refuse, finishCompletion: refuse, pendingCompletions: refuse, closurePage: refuse, releaseClosed: refuse };
}
