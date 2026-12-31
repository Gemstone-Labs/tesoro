import { VersionedTransaction, type Connection } from "@solana/web3.js";
import bs58 from "bs58";

/** Something was sent and nobody could say what became of it: it may be on chain. Never read as "failed", and never sent again unasked. */
export abstract class SendUnclearError extends Error {}

/** A transaction this page sent, with no outcome in time. */
export class TxUnconfirmedError extends SendUnclearError {
  constructor(
    readonly sig: string,
    readonly lastValidBlockHeight?: number,
    options?: ErrorOptions,
  ) {
    super(`base tx not confirmed ${sig}`, options);
  }
}

/** The transaction landed and failed: nothing it did is on chain. */
export class TxFailedError extends Error {
  constructor(
    readonly sig: string,
    readonly txErr: unknown,
    logs: string[] = [],
  ) {
    super(`base tx failed ${sig}: ${JSON.stringify(txErr)}\n${logs.join("\n")}`);
  }
}

export const NOTHING_TAKEN = "That didn’t go through, so nothing was taken. Try again.";
/** The transaction was sent, did not land and no longer can: nothing it did is on chain. */
export class TxExpiredError extends Error {
  constructor(message = NOTHING_TAKEN, options?: ErrorOptions) {
    super(message, options);
  }
}

/** "expired": it is past its last valid block height and never landed, so it never will. */
export type TxOutcome = "landed" | "failed" | "expired" | "unknown";

export type StatusReader = Pick<Connection, "getSignatureStatuses" | "getEpochInfo">;
export type Sender = StatusReader & Pick<Connection, "sendRawTransaction" | "getTransaction">;

/** The signature a signed transaction is known by. */
export const signatureOf = (raw: Uint8Array): string => bs58.encode(VersionedTransaction.deserialize(raw).signatures[0]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Status = Awaited<ReturnType<Connection["getSignatureStatuses"]>>["value"][number];
const isConfirmed = (st: Status): st is NonNullable<Status> => st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized";
const outcomeOf = (st: NonNullable<Status>): { outcome: TxOutcome; err?: unknown } => (st.err ? { outcome: "failed", err: st.err } : { outcome: "landed" });

/**
 * One look at what became of a sent transaction. "expired" takes two answers that fit together: the finalized chain is past the
 * last block that could hold it, and the node that has no such transaction has itself come that far. One RPC address can be
 * many nodes, and one that lags knows neither the blockhash nor a transaction that landed.
 */
export async function lookUpTx(conn: StatusReader, sig: string, lastValidBlockHeight?: number): Promise<{ outcome: TxOutcome; err?: unknown }> {
  // Read before the transaction is looked for, so one in the last valid block is then seen.
  const end = lastValidBlockHeight === undefined ? null : await conn.getEpochInfo("finalized");
  const { context, value } = await conn.getSignatureStatuses([sig], { searchTransactionHistory: true });
  const st = value[0];
  if (isConfirmed(st)) return outcomeOf(st);
  const over = !st && !!end && (end.blockHeight ?? 0) > lastValidBlockHeight! && context.slot >= end.absoluteSlot;
  return { outcome: over ? "expired" : "unknown" };
}

/** The time a page waits for the outcome of what was sent: a transaction that never landed is known to be over about 75 s after it was built, and up to about 110 s while the chain is slow. */
export const SETTLE_LIMIT_MS = 110_000;
const POLL_MS = 500;
/** Every so many looks the same bytes go out again (they can land only once) and the chain is asked whether they still can. */
const RESEND_EVERY = 10;

/**
 * Sends a fully signed base-layer transaction and waits for its outcome: the one way a page sends one (eslint refuses the others).
 * Resolves with the signature once it is confirmed. Throws `TxFailedError` (landed and failed) or `TxExpiredError` (never landed and
 * no longer can), after which nothing of it is on chain; and `TxUnconfirmedError` when nobody could say. An error from the send
 * itself is none of these: the reply can be lost after the transaction went through, so the chain is asked all the same.
 */
export async function sendSettled(conn: Sender, raw: Uint8Array, lastValidBlockHeight?: number): Promise<string> {
  const sig = signatureOf(raw);
  const send = () => conn.sendRawTransaction(raw, { skipPreflight: true }).then(() => undefined, (e: unknown) => e);
  const refused = await send();
  const until = Date.now() + SETTLE_LIMIT_MS;
  const look = async (): Promise<{ outcome: TxOutcome; err?: unknown }> => {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    return isConfirmed(st) ? outcomeOf(st) : { outcome: "unknown" };
  };
  for (let i = 1; Date.now() < until; i++) {
    const again = i % RESEND_EVERY === 0;
    if (again) await send();
    // A look that failed says nothing about the transaction: keep waiting.
    const { outcome, err } = await (again ? lookUpTx(conn, sig, lastValidBlockHeight) : look()).catch(() => ({ outcome: "unknown" as const, err: undefined }));
    if (outcome === "landed") return sig;
    if (outcome === "failed") {
      const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
      throw new TxFailedError(sig, err, t?.meta?.logMessages ?? []);
    }
    if (outcome === "expired") throw new TxExpiredError(undefined, { cause: refused });
    await sleep(POLL_MS);
  }
  throw new TxUnconfirmedError(sig, lastValidBlockHeight, { cause: refused });
}

/** Settles what became of a transaction sent earlier, by this page or one before it. RPC errors count as no news. */
export async function txOutcome(conn: StatusReader, sig: string, lastValidBlockHeight?: number, timeoutMs = 90_000, pollMs = 1000): Promise<TxOutcome> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const { outcome } = await lookUpTx(conn, sig, lastValidBlockHeight).catch(() => ({ outcome: "unknown" as const }));
    if (outcome !== "unknown") return outcome;
    await sleep(pollMs);
  }
  return "unknown";
}
