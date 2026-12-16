/**
 * A Tournament's draw as tesoro_core keeps it: the Tournament (stage, frozen money and plan, the latest draw request, the
 * randomness and what each prize became), its TXP records and its 16 shards. The keeper's Tournament run, the Tournament page
 * and "check the draw" all read it here. Every amount is a `bigint` in base units.
 */
import { BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import bs58 from "bs58";
import { PublicKey, type Connection } from "@solana/web3.js";
import coreIdl from "../idl/tesoro_core.json";
import type { PrizePlan, PrizeRules } from "@/lib/tournament/rules";
import { CORE_ID, configPda, poolPda, rolloverPda, shardPda, tournamentPda, txpRecordPda } from "./pdas";
import { tokenAmount } from "./token";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
type Raw = Record<string, any>;
const big = (v: { toString(): string }) => BigInt(v.toString());
const key = (v: PublicKey | number[] | Uint8Array) => (v instanceof PublicKey ? v : new PublicKey(Uint8Array.from(v)));
const variant = (v: Record<string, unknown>) => Object.keys(v)[0];

/** Sixteen TXP shards per Tournament (`["v2", "tshard", n, k]`). */
export const TXP_SHARDS = 16;

export type TournamentStage = "running" | "sealed" | "drawing" | "drawn" | "rolledOver" | "closed";
const STAGES: Record<string, TournamentStage> = { Running: "running", Sealed: "sealed", Drawing: "drawing", Drawn: "drawn", RolledOver: "rolledOver", Closed: "closed" };
/** Stage order, for "at least Drawing" checks. */
export const STAGE_ORDER: readonly TournamentStage[] = ["running", "sealed", "drawing", "drawn", "rolledOver", "closed"];
export const stageAtLeast = (s: TournamentStage, min: TournamentStage) => STAGE_ORDER.indexOf(s) >= STAGE_ORDER.indexOf(min);

export type AskedFrom = "nobody" | "magicblock" | "orao";

export interface TournamentRulesSnapshot {
  prize: PrizeRules;
  maxPayoutPerTxp: bigint;
  sealGraceSecs: number;
  reviewSecs: number;
  claimSecs: number;
}

export interface TournamentState {
  address: PublicKey;
  n: bigint;
  /** Unix seconds. */
  start: number;
  end: number;
  rules: TournamentRulesSnapshot;
  stage: TournamentStage;
  totalTxp: bigint;
  /** Who opened it: the Pool's rent goes back there at `close_tournament`. */
  payer: PublicKey;
  sealCursor: bigint;
  recordsDigest: Uint8Array;
  sealedAt: number;
  frozen: bigint;
  plan: PrizePlan;
  /** The ORAO backup was on when it opened. */
  backup: boolean;
  drawFrom: number;
  req: { asked: AskedFrom; window: bigint; end: number; pending: boolean; oraoSeed: Uint8Array; oraoRequest: PublicKey };
  randomness: Uint8Array;
  drawnAt: number;
  bigResolved: number;
  /** The TesoroAccount each resolved big prize went to; null for none. Index 0 is the grand prize. */
  bigWinners: (PublicKey | null)[];
  bigToRollover: number;
  bigPaid: number;
  smallDone: Uint8Array;
}

/** When sealing may begin, when review ends, when the claim window ends (unix seconds). */
export const sealFrom = (t: Pick<TournamentState, "end" | "rules">) => t.end + t.rules.sealGraceSecs;
export const reviewUntil = (t: Pick<TournamentState, "sealedAt" | "rules">) => t.sealedAt + t.rules.reviewSecs;
export const claimUntil = (t: Pick<TournamentState, "drawnAt" | "rules">) => t.drawnAt + t.rules.claimSecs;

export const bigFlag = (flags: number, prize: number) => (flags & (1 << prize)) !== 0;
export const smallIsDone = (t: Pick<TournamentState, "smallDone">, k: number) => ((t.smallDone[k >> 3] ?? 0) & (1 << (k & 7))) !== 0;
/** A resolved big prize with a winner that is neither paid nor sent to the Rollover. */
export const bigClaimable = (t: Pick<TournamentState, "bigResolved" | "bigToRollover" | "bigPaid">, prize: number) =>
  prize < t.bigResolved && !bigFlag(t.bigToRollover, prize) && !bigFlag(t.bigPaid, prize);

export function decodeTournamentState(address: PublicKey, data: Uint8Array): TournamentState {
  const t: Raw = coder.decode("Tournament", Buffer.from(data));
  const r = t.rules;
  const p = r.prize_rules;
  return {
    address,
    n: big(t.n),
    start: Number(t.start),
    end: Number(t.end),
    rules: {
      prize: { grandBps: p.grand_bps, bigCount: p.big_count, bigBps: p.big_bps, smallBps: p.small_bps, smallPrize: big(p.small_prize), maxSmall: p.max_small },
      maxPayoutPerTxp: big(r.max_payout_per_txp),
      sealGraceSecs: Number(r.seal_grace_secs),
      reviewSecs: Number(r.review_secs),
      claimSecs: Number(r.claim_secs),
    },
    stage: STAGES[variant(t.stage)],
    totalTxp: big(t.total_txp),
    payer: key(t.payer),
    sealCursor: big(t.seal_cursor),
    recordsDigest: Uint8Array.from(t.records_digest),
    sealedAt: Number(t.sealed_at),
    frozen: big(t.frozen),
    plan: { grand: big(t.plan.grand), bigEach: big(t.plan.big_each), bigCount: t.plan.big_count, smallPrize: big(t.plan.small_prize), smallCount: t.plan.small_count, remainder: big(t.plan.remainder) },
    backup: variant(t.backup_vrf) === "Orao",
    drawFrom: Number(t.draw_from),
    req: {
      asked: ({ Nobody: "nobody", MagicBlock: "magicblock", Orao: "orao" } as const)[variant(t.req_asked) as "Nobody" | "MagicBlock" | "Orao"],
      window: big(t.req_window),
      end: Number(t.req_end),
      pending: t.req_pending,
      oraoSeed: Uint8Array.from(t.orao_seed),
      oraoRequest: key(t.orao_request),
    },
    randomness: Uint8Array.from(t.randomness),
    drawnAt: Number(t.drawn_at),
    bigResolved: t.big_resolved,
    bigWinners: (t.big_winners as PublicKey[]).map((w) => (key(w).equals(PublicKey.default) ? null : key(w))),
    bigToRollover: flags(t.big_to_rollover),
    bigPaid: flags(t.big_paid),
    smallDone: Uint8Array.from(t.small_done),
  };
}

/** A tuple struct decodes as `[u16]` or `{ 0: u16 }` depending on the coder. */
const flags = (v: unknown): number => Number(Array.isArray(v) ? v[0] : ((v as Record<string, unknown>)[0] ?? (v as Record<string, unknown>)["0"] ?? 0));

export interface TxpRecordState {
  address: PublicKey;
  n: bigint;
  /** The TesoroAccount (not the wallet). */
  account: PublicKey;
  txp: bigint;
  sealedStart: bigint;
  sealed: boolean;
  excluded: boolean;
  payer: PublicKey;
}

export function decodeTxpRecord(address: PublicKey, data: Uint8Array): TxpRecordState {
  const r: Raw = coder.decode("TxpRecord", Buffer.from(data));
  return { address, n: big(r.n), account: key(r.account), txp: big(r.txp), sealedStart: big(r.sealed_start), sealed: r.sealed, excluded: r.excluded, payer: key(r.payer) };
}

/** A discriminator scan can return records from an earlier core at the same program ID. */
export function scannedTxpRecords(rows: readonly { pubkey: PublicKey; account: { data: Uint8Array } }[], n: bigint): TxpRecordState[] {
  return rows.map(r => decodeTxpRecord(r.pubkey, r.account.data))
    .filter(r => r.n === n && txpRecordPda(r.n, r.account).equals(r.address));
}

export interface TxpShardState {
  address: PublicKey;
  n: bigint;
  index: number;
  records: bigint;
  totalTxp: bigint;
  sealed: bigint;
  payer: PublicKey;
}

export function decodeTxpShard(address: PublicKey, data: Uint8Array): TxpShardState {
  const s: Raw = coder.decode("TxpShard", Buffer.from(data));
  return { address, n: big(s.n), index: s.index, records: big(s.records), totalTxp: big(s.total_txp), sealed: big(s.sealed), payer: key(s.payer) };
}

/** The wallet (authority) of a TesoroAccount: small prizes go to its USDO account. */
export const accountAuthority = (data: Uint8Array): PublicKey => key((coder.decode("TesoroAccount", Buffer.from(data)) as Raw).authority);

const discriminator = (name: string) => Uint8Array.from(coder.accountDiscriminator(name));
export const TXP_RECORD_DISCRIMINATOR = discriminator("TxpRecord");
export const TXP_SHARD_DISCRIMINATOR = discriminator("TxpShard");
export const TOURNAMENT_DISCRIMINATOR = discriminator("Tournament");
const startsWith = (data: Uint8Array, prefix: Uint8Array) => data.length >= prefix.length && prefix.every((b, i) => data[i] === b);
export const isTxpRecord = (data: Uint8Array) => startsWith(data, TXP_RECORD_DISCRIMINATOR);

/** `n` of a TXP record or shard sits right after the discriminator and the bump. */
export const N_OFFSET = 9;
const u64le = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

/** The memcmp filters (base58, as every RPC takes them) that list Tournament `n`'s TXP records, or its shards. */
export function recordFilters(n: bigint, kind: "record" | "shard" = "record") {
  const disc = kind === "record" ? TXP_RECORD_DISCRIMINATOR : TXP_SHARD_DISCRIMINATOR;
  return [{ memcmp: { offset: 0, bytes: bs58.encode(disc) } }, { memcmp: { offset: N_OFFSET, bytes: bs58.encode(u64le(n)) } }];
}

type Reader = Pick<Connection, "getMultipleAccountsInfo">;

/** Tournaments `ns` (null for one never opened), read in batches of 100. */
export async function readTournaments(conn: Reader, ns: bigint[]): Promise<(TournamentState | null)[]> {
  const out: (TournamentState | null)[] = [];
  for (let i = 0; i < ns.length; i += 100) {
    const keys = ns.slice(i, i + 100).map(tournamentPda);
    const infos = await conn.getMultipleAccountsInfo(keys, "confirmed");
    infos.forEach((info, j) => out.push(info && info.owner.equals(CORE_ID) ? decodeTournamentState(keys[j], info.data) : null));
  }
  return out;
}

/** The 16 shards of Tournament `n` in order; null for one never created. */
export async function readShards(conn: Reader, n: bigint): Promise<(TxpShardState | null)[]> {
  const keys = Array.from({ length: TXP_SHARDS }, (_, k) => shardPda(n, k));
  const infos = await conn.getMultipleAccountsInfo(keys, "confirmed");
  return infos.map((info, k) => (info && info.owner.equals(CORE_ID) ? decodeTxpShard(keys[k], info.data) : null));
}

/** What the prize money looks like right now: Tournament `n`'s Pool and the Rollover. */
export async function readPrizeMoney(conn: Reader, n: bigint): Promise<{ pool: bigint; rollover: bigint }> {
  const [pool, rollover] = await conn.getMultipleAccountsInfo([poolPda(n), rolloverPda()], "confirmed");
  return { pool: tokenAmount(pool), rollover: tokenAmount(rollover) };
}

/** The Config's admin, KYC key and backup choice, which the plain `decodeConfig` leaves out. */
export async function readDrawConfig(conn: Reader): Promise<{ admin: PublicKey; kycAuthority: PublicKey; rollover: PublicKey; backup: boolean } | null> {
  const [c] = await conn.getMultipleAccountsInfo([configPda()], "confirmed");
  if (!c) return null;
  const v: Raw = coder.decode("Config", Buffer.from(c.data));
  return { admin: key(v.admin), kycAuthority: key(v.kyc_authority), rollover: key(v.rollover), backup: variant(v.backup_vrf) === "Orao" };
}
