import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { CORE_ID, tournamentPda } from "../../lib/chain/core/pdas";
import type { TxpRecordState } from "../../lib/chain/core/tournament-state";
import type { Rpc } from "../history/rpc";

/**
 * The Tournament's history (migration 0031). tesoro_core logs each Tournament step as an event (`emit!`, a "Program data:"
 * log line), not as an event-CPI, so the Match history's path never sees them. The keeper reads the transactions of each
 * Tournament account and stores every such event tesoro_core itself logged, by transaction and instruction position.
 */

export const TOURNAMENT_EVENTS = [
  "TournamentOpened",
  "TournamentSealed",
  "RecordExcluded",
  "DrawRequested",
  "DrawAsked",
  "TournamentDrawn",
  "BigPrizeResolved",
  "BigPrizeClaimed",
  "BigPrizeVoided",
  "SmallPrizePaid",
  "TournamentRolledOver",
] as const;
export type TournamentEventName = (typeof TOURNAMENT_EVENTS)[number];
const NAMES = new Set<string>(TOURNAMENT_EVENTS);

const coder = new anchor.BorshEventCoder(coreIdl as anchor.Idl);

/** A Tournament event as stored: u64s and keys as strings, byte arrays as hex, enum variants as their lower-camel name. */
export interface TournamentEvent {
  name: TournamentEventName;
  n: bigint;
  /** The top-level instruction that logged it, and its place among that instruction's core events. */
  ix: number;
  seq: number;
  payload: Record<string, unknown>;
}

function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (anchor.BN.isBN(v)) return (v as anchor.BN).toString();
  if (v instanceof PublicKey) return v.toBase58();
  if (Array.isArray(v)) return v.every((x) => typeof x === "number") ? Buffer.from(v as number[]).toString("hex") : v.map(plain);
  if (typeof v === "object") {
    const keys = Object.keys(v as object);
    const first = keys[0];
    // An Anchor enum value: { Orao: {} }.
    if (keys.length === 1 && first && /^[A-Z]/.test(first) && Object.keys((v as Record<string, object>)[first] ?? {}).length === 0) return first[0].toLowerCase() + first.slice(1);
    return Object.fromEntries(keys.map((k) => [k, plain((v as Record<string, unknown>)[k])]));
  }
  return v;
}

const INVOKE = /^Program (\w+) invoke \[(\d+)\]$/;
const LEAVE = /^Program (\w+) (success|failed)/;

/**
 * The Tournament events tesoro_core logged in a transaction, from its log messages. A "Program data:" line belongs to the
 * program on top of the runtime's invoke stack; only the runtime writes "invoke", "success" and "Program data:" lines (a
 * program's own `msg!` is prefixed "Program log:"), so no other program can log one in tesoro_core's name. `truncated` is
 * set when the runtime cut the logs: events after the cut are missing.
 */
export function tournamentEventsOfLogs(logs: string[], core: string = CORE_ID.toBase58()): { events: TournamentEvent[]; truncated: boolean } {
  const stack: string[] = [];
  const events: TournamentEvent[] = [];
  let ix = -1;
  let seq = 0;
  let truncated = false;
  for (const line of logs) {
    const invoke = INVOKE.exec(line);
    if (invoke) {
      if (invoke[2] === "1") {
        ix += 1;
        seq = 0;
        stack.length = 0;
      }
      stack.push(invoke[1]);
      continue;
    }
    if (LEAVE.test(line)) {
      stack.pop();
      continue;
    }
    if (line === "Log truncated") {
      truncated = true;
      break;
    }
    if (!line.startsWith("Program data: ") || stack[stack.length - 1] !== core) continue;
    const position = seq++;
    let event;
    try {
      event = coder.decode(line.slice("Program data: ".length).split(" ")[0]);
    } catch {
      event = null;
    }
    if (!event || !NAMES.has(event.name)) continue;
    const payload = plain(event.data) as Record<string, unknown>;
    events.push({ name: event.name as TournamentEventName, n: BigInt(String(payload.n)), ix, seq: position, payload });
  }
  return { events, truncated };
}

// ---- Indexing ------------------------------------------------------------------------------------------------------

/** What indexing reads from the chain. */
export interface TournamentChain {
  /** Every successful-or-failed signature that touched `address` after `until` (exclusive), newest first. */
  signatures(address: PublicKey, until: string | null): Promise<string[]>;
  /** The finalized transaction's slot, time, error and logs; null when it cannot be read yet. */
  transaction(signature: string): Promise<{ slot: number; blockTime: number | null; err: unknown; logs: string[] } | null>;
}

export interface TournamentScan {
  newest: string | null;
  done: boolean;
  /** Sealed records kept (null until they are). */
  records: number | null;
}

export async function tournamentScan(rpc: Rpc, n: bigint): Promise<TournamentScan> {
  const r = (await rpc("tournament_scan_of", { p_n: n.toString() })) as { newest: string | null; done: boolean; records: number | string | null } | null;
  return { newest: r?.newest ?? null, done: !!r?.done, records: r?.records == null ? null : Number(r.records) };
}

/**
 * Stores the events of every transaction of Tournament `n` not read yet, oldest first, moving the cursor after each, so a
 * run cut short resumes where it stopped. A transaction not readable yet stops the pass. `finished` (closed, records and
 * shards closed) marks the Tournament done after this pass. Returns how many events were new.
 */
export async function indexTournament(chain: TournamentChain, rpc: Rpc, n: bigint, o: { finished: boolean; warn?: (m: string) => void }): Promise<number> {
  const scan = await tournamentScan(rpc, n);
  if (scan.done) return 0;
  const sigs = (await chain.signatures(tournamentPda(n), scan.newest)).reverse();
  let added = 0;
  for (const signature of sigs) {
    const tx = await chain.transaction(signature);
    if (!tx) throw new Error(`Tournament ${n}: transaction ${signature} is not readable yet; the history waits for it`);
    if (!tx.err) {
      const { events, truncated } = tournamentEventsOfLogs(tx.logs);
      if (truncated) o.warn?.(`Tournament ${n}: the logs of ${signature} were cut; events after the cut are not in the history`);
      for (const e of events) {
        const p = { signature, ix: e.ix, seq: e.seq, slot: tx.slot, block_time: tx.blockTime, n: e.n.toString(), name: e.name, payload: e.payload };
        if (await rpc("ingest_tournament_event", { p })) added += 1;
      }
    }
    await rpc("set_tournament_scan", { p_n: n.toString(), p_newest: signature, p_done: false });
  }
  if (o.finished) await rpc("set_tournament_scan", { p_n: n.toString(), p_newest: null, p_done: true });
  return added;
}

/** Keeps a drawn Tournament's sealed records (the draw's lines); returns how many are kept. */
export async function keepSealedRecords(rpc: Rpc, n: bigint, records: TxpRecordState[]): Promise<number> {
  const rows = records.map((r) => ({ account: r.account.toBase58(), record: r.address.toBase58(), txp: r.txp.toString(), sealed_start: r.sealedStart.toString(), excluded: r.excluded }));
  return Number(await rpc("save_tournament_records", { p_n: n.toString(), p_rows: rows }));
}

// ---- Reads ---------------------------------------------------------------------------------------------------------

export interface StoredTournamentEvent {
  signature: string;
  ix: number;
  seq: number;
  slot: number;
  blockTime: number | null;
  name: TournamentEventName;
  payload: Record<string, unknown>;
}

export interface KeptRecord {
  account: string;
  record: string;
  txp: bigint;
  sealedStart: bigint;
  excluded: boolean;
}

export async function tournamentEvents(rpc: Rpc, n: bigint): Promise<StoredTournamentEvent[]> {
  const rows = (await rpc("tournament_events_of", { p_n: n.toString() })) as { signature: string; ix: number; seq: number; slot: number | string; block_time: number | string | null; name: TournamentEventName; payload: Record<string, unknown> }[];
  return rows.map((r) => ({ signature: r.signature, ix: r.ix, seq: r.seq, slot: Number(r.slot), blockTime: r.block_time == null ? null : Number(r.block_time), name: r.name, payload: r.payload }));
}

export async function keptRecords(rpc: Rpc, n: bigint): Promise<KeptRecord[]> {
  const rows = (await rpc("tournament_records_of", { p_n: n.toString() })) as { account: string; record: string; txp: string; sealed_start: string; excluded: boolean }[];
  return rows.map((r) => ({ account: r.account, record: r.record, txp: BigInt(r.txp), sealedStart: BigInt(r.sealed_start), excluded: r.excluded }));
}

export interface AccountPrize {
  n: bigint;
  kind: "big-won" | "big-claimed" | "small-paid";
  prize: number;
  amount: bigint | null;
  signature: string;
  blockTime: number | null;
}

/** The prizes an Account won, newest Tournament first. */
export async function prizesOf(rpc: Rpc, account: string): Promise<AccountPrize[]> {
  const rows = (await rpc("tournament_prizes_of", { p_account: account })) as { signature: string; block_time: number | string | null; n: number | string; name: string; payload: Record<string, unknown> }[];
  return rows.map((r) => ({
    n: BigInt(r.n),
    kind: r.name === "SmallPrizePaid" ? "small-paid" : r.name === "BigPrizeClaimed" ? "big-claimed" : "big-won",
    prize: Number(r.payload.prize),
    amount: r.payload.amount == null ? null : BigInt(String(r.payload.amount)),
    signature: r.signature,
    blockTime: r.block_time == null ? null : Number(r.block_time),
  }));
}
