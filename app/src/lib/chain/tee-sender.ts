import { type Connection, type PublicKey, SendTransactionError, Transaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";

export const TEE_POLL_MS = 250;
export const TEE_POLL_TRIES = 120;

interface TeeSigner {
  publicKey: PublicKey;
  signTransaction<T extends Transaction>(tx: T): Promise<T>;
}

type OnTx = (step: string, layer: "tee", signature: string) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries - 1) throw e;
      await sleep(750 * (i + 1));
    }
  }
}

/** A rollup blockhash is reused for this long, so a short turn does not spend a round trip on one. */
export const BLOCKHASH_TTL_MS = 20_000;

function blockhashRefused(error: unknown): boolean {
  const rpc = error as { message?: string; data?: { err?: unknown } } | null;
  return rpc?.data?.err === "BlockhashNotFound" || /\bblockhash\s*(?:not\s*found|expired)\b/i.test(rpc?.message ?? String(error));
}

/** The rollup, or our way to it, said no: the transaction did not run. Any other error of a send says nothing about it. */
const refused = (e: unknown): boolean => e instanceof SendTransactionError || blockhashRefused(e) || (e instanceof Error && (e.name === "TeeUnreachableError" || /^4\d\d\b/.test(e.message)));

/** After a lost reply the rollup is asked for this long whether the transaction ran: it runs one within a second or so of getting it. */
export const LOST_LOOK_MS = 10_000;
/** It is asked no longer once it has answered for this long that it does not have it. */
export const NOT_THERE_MS = 3_000;

/** Nobody could say whether the transaction ran: it may have. Its message is the lost reply's own, so `plainError` reads it as before. */
export class LostReplyError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** A transaction handed to the rollup. `lost`: the reply was, so nobody knows yet whether it got there. */
interface Handed {
  sig: string;
  lost?: unknown;
}

/** Hands a signed transaction to the rollup. Throws when it was refused. */
export async function handToRollup(conn: Connection, signed: Transaction): Promise<Handed> {
  try {
    return { sig: await conn.sendRawTransaction(signed.serialize(), { skipPreflight: true }) };
  } catch (e) {
    if (refused(e)) throw e;
    return { sig: bs58.encode(signed.signature!), lost: e };
  }
}

/**
 * Waits until the rollup says what became of a transaction it was handed. A reply that was lost, for the send or for a look, is not taken for a
 * failure when the caller asks to `lookUp`: the rollup is asked for `LOST_LOOK_MS` more, and only then does the caller hear of that error.
 */
export async function rollupOutcome(conn: Connection, step: string, { sig, lost }: Handed, lookUp = false): Promise<string> {
  const lookMs = lookUp ? LOST_LOOK_MS : 0;
  let notThere: number | undefined;
  let until = lost === undefined ? Infinity : Date.now() + lookMs;
  for (let i = 0; i < TEE_POLL_TRIES && Date.now() < until; i++) {
    const look = conn.getSignatureStatuses([sig]).then((r) => {
      if (!r.value[0]) notThere ??= Date.now();
      return r.value[0];
    }, (e: unknown) => {
      lost ??= e;
      until = Math.min(until, Date.now() + lookMs);
      return null;
    });
    // Once a reply was lost, a look nobody answers does not hold the page past the limit.
    const st = await (until === Infinity ? look : Promise.race([look, sleep(until - Date.now()).then(() => null)]));
    if (st?.err) {
      const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
      throw new Error(`${step} failed ${sig}: ${JSON.stringify(st.err)}\n${t?.meta?.logMessages?.join("\n") ?? ""}`);
    }
    if (st) return sig;
    if (lost !== undefined && notThere !== undefined && Date.now() - notThere >= NOT_THERE_MS) break;
    await sleep(TEE_POLL_MS);
  }
  throw new LostReplyError(lost ?? new Error(`${step} not confirmed ${sig}`));
}

export class TeeSender {
  /** The cached rollup blockhash per connection, with every message already sent under it. */
  private readonly hashes = new Map<Connection, { hash: string; at: number; sent: Set<string> }>();

  /** `onTx` is read when a step confirms, not when it is sent: a UI replaces or clears the logger while it is mounted. */
  constructor(
    private readonly onTx: () => OnTx | undefined = () => undefined,
    /**
     * Whether a move whose reply was lost is looked up before the send ends (`rollupOutcome`). Only for a Game where pressing again could be
     * a second move or the wrong advice, and only in a page. Elsewhere it holds back the next press: a Railcar Jump is ranked by when it lands.
     */
    private readonly lookUp: () => boolean = () => false,
  ) {}

  private async blockhash(conn: Connection, fresh = false): Promise<{ hash: string; sent: Set<string> }> {
    const seen = this.hashes.get(conn);
    if (seen && !fresh && Date.now() - seen.at < BLOCKHASH_TTL_MS) return seen;
    const hash = (await withRetry(() => conn.getLatestBlockhash())).blockhash;
    // the rollup may hand the same hash out again, or a concurrent send may have just cached it: what was sent under it still counts
    const current = this.hashes.get(conn);
    const entry = { hash, at: Date.now(), sent: current?.hash === hash ? current.sent : new Set<string>() };
    this.hashes.set(conn, entry);
    return entry;
  }

  /**
   * Sets a blockhash under which these exact bytes were never sent. `resolve` and `claim_timeout` take no arguments, so the
   * same Player sending one twice under one hash would send the same transaction: it carries the first one's signature, the
   * rollup answers with the first one's result, and nothing runs.
   */
  private async setBlockhash(conn: Connection, tx: Transaction): Promise<void> {
    for (let i = 0; i < 20; i++) {
      const entry = await this.blockhash(conn, i > 0);
      tx.recentBlockhash = entry.hash;
      const message = tx.serializeMessage().toString("base64");
      if (!entry.sent.has(message)) {
        entry.sent.add(message);
        return;
      }
      if (i > 0) await sleep(100);
    }
    throw new Error("The rollup kept the same blockhash: try again");
  }

  async send(conn: Connection, step: string, ixs: TransactionInstruction[], signer: TeeSigner): Promise<string> {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = signer.publicKey;
    let handed: Handed;
    for (let attempt = 0; ; attempt++) {
      await this.setBlockhash(conn, tx);
      const signed = await signer.signTransaction(tx);
      try {
        handed = await handToRollup(conn, signed);
        break;
      } catch (e) {
        this.expireHash(conn);
        if (attempt > 0 || !blockhashRefused(e)) throw e;
      }
    }
    if (handed.lost !== undefined) this.expireHash(conn);
    try {
      const sig = await rollupOutcome(conn, step, handed, this.lookUp());
      this.onTx()?.(step, "tee", sig);
      return sig;
    } catch (e) {
      // An expired cached hash is the one failure worth a fresh hash next time.
      this.expireHash(conn);
      throw e;
    }
  }

  /** The next send fetches a new hash; what was sent under the old one is kept in case the rollup hands it out again. */
  private expireHash(conn: Connection): void {
    const seen = this.hashes.get(conn);
    if (seen) seen.at = -Infinity;
  }
}
