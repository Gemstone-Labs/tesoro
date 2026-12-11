import type { ConfirmedSignatureInfo, Connection } from "@solana/web3.js";
import { decodeMatchRecords, innerInstructionsOf, type MatchRecord } from "../../app/src/server/history/events.ts";
import { eventAuthority } from "./kit.ts";

/** What the scan reads from a connection. */
export type ScanConn = Pick<Connection, "getSignaturesForAddress" | "getTransaction">;

/** A transaction of tesoro_core that emitted Match records. */
export interface TxRecords {
  signature: string;
  slot: number;
  blockTime: number | null;
  records: MatchRecord[];
  finalized?: boolean;
}

export interface CollectOpts {
  /** Stop at this signature (the newest one already handled). */
  until?: string;
  /** Stop once a page reaches transactions older than this block time (unix seconds). */
  olderThan?: number;
  maxPages?: number;
  pageSize?: number;
}

/**
 * The signatures of transactions that touched core's event authority, newest first, failed ones dropped. Every
 * event-CPI of core carries that account, so this is exactly the list of transactions that emitted a record (plus
 * anything a stranger put the account into; `decodeMatchRecords` ignores those).
 */
export async function collectSignatures(conn: ScanConn, opts: CollectOpts = {}): Promise<ConfirmedSignatureInfo[]> {
  const out: ConfirmedSignatureInfo[] = [];
  const size = opts.pageSize ?? 1000;
  let before: string | undefined;
  let reachedEnd = false;
  for (let page = 0; page < (opts.maxPages ?? 20); page++) {
    const batch = await conn.getSignaturesForAddress(eventAuthority, { before, until: opts.until, limit: size }, "finalized");
    if (!batch.length) {
      reachedEnd = true;
      break;
    }
    let older = false;
    for (const s of batch) {
      if (opts.olderThan !== undefined && s.blockTime != null && s.blockTime < opts.olderThan) older = true;
      else if (!s.err) out.push(s);
    }
    if (older || batch.length < size) {
      reachedEnd = true;
      break;
    }
    before = batch[batch.length - 1].signature;
  }
  if (!reachedEnd) throw new Error(`event scan stopped after ${opts.maxPages ?? 20} page(s) before reaching ${opts.olderThan !== undefined ? new Date(opts.olderThan * 1000).toISOString() : opts.until ?? "the end of history"}; raise maxPages`);
  return out;
}

/** The Match records of one transaction; null when it cannot be read (pruned, dropped). */
export async function transactionRecords(conn: ScanConn, sig: ConfirmedSignatureInfo): Promise<TxRecords | null> {
  const tx = await conn.getTransaction(sig.signature, { maxSupportedTransactionVersion: 0, commitment: "finalized" });
  if (!tx) return null;
  return { signature: sig.signature, slot: tx.slot, blockTime: tx.blockTime ?? sig.blockTime ?? null, records: decodeMatchRecords(innerInstructionsOf(tx as any)), finalized: true };
}

/** `fn` over `items` with at most `n` in flight; results keep the order of `items`. */
export async function pooled<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}
