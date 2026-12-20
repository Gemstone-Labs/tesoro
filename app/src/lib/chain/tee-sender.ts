import { type Connection, type PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";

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

export class TeeSender {
  /** The cached rollup blockhash per connection, with every message already sent under it. */
  private readonly hashes = new Map<Connection, { hash: string; at: number; sent: Set<string> }>();

  /** `onTx` is read when a step confirms, not when it is sent: a UI replaces or clears the logger while it is mounted. */
  constructor(private readonly onTx: () => OnTx | undefined = () => undefined) {}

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
    let sig: string;
    for (let attempt = 0; ; attempt++) {
      await this.setBlockhash(conn, tx);
      const raw = (await signer.signTransaction(tx)).serialize();
      try {
        sig = await conn.sendRawTransaction(raw, { skipPreflight: true });
        break;
      } catch (e) {
        this.expireHash(conn);
        if (attempt > 0 || !blockhashRefused(e)) throw e;
      }
    }
    for (let i = 0; i < TEE_POLL_TRIES; i++) {
      let st;
      try {
        st = (await conn.getSignatureStatuses([sig])).value[0];
      } catch (e) {
        this.expireHash(conn);
        throw e;
      }
      if (st) {
        if (st.err) {
          const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
          // an expired cached hash is the one failure worth a fresh hash next time
          this.expireHash(conn);
          throw new Error(`${step} failed ${sig}: ${JSON.stringify(st.err)}\n${t?.meta?.logMessages?.join("\n") ?? ""}`);
        }
        this.onTx()?.(step, "tee", sig);
        return sig;
      }
      await sleep(TEE_POLL_MS);
    }
    this.expireHash(conn);
    throw new Error(`${step} not confirmed ${sig}`);
  }

  /** The next send fetches a new hash; what was sent under the old one is kept in case the rollup hands it out again. */
  private expireHash(conn: Connection): void {
    const seen = this.hashes.get(conn);
    if (seen) seen.at = -Infinity;
  }
}
