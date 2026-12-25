import type { Connection } from "@solana/web3.js";

/** The transaction was sent but did not confirm in time. It may still land until its blockhash expires. */
export class TxUnconfirmedError extends Error {
  constructor(
    readonly sig: string,
    readonly lastValidBlockHeight?: number,
  ) {
    super(`base tx not confirmed ${sig}`);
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

/** The transaction was sent, did not land and no longer can: nothing it did is on chain. */
export class TxExpiredError extends Error {}

/** "expired": it is past its last valid block height and never landed, so it never will. */
export type TxOutcome = "landed" | "failed" | "expired" | "unknown";

export type StatusReader = Pick<Connection, "getSignatureStatuses" | "getEpochInfo">;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return st.err ? { outcome: "failed", err: st.err } : { outcome: "landed" };
  const over = !st && !!end && (end.blockHeight ?? 0) > lastValidBlockHeight! && context.slot >= end.absoluteSlot;
  return { outcome: over ? "expired" : "unknown" };
}

/** Settles what became of a sent transaction that did not confirm in time. RPC errors count as no news. */
export async function txOutcome(conn: StatusReader, sig: string, lastValidBlockHeight?: number, timeoutMs = 90_000, pollMs = 1000): Promise<TxOutcome> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const { outcome } = await lookUpTx(conn, sig, lastValidBlockHeight).catch(() => ({ outcome: "unknown" as const }));
    if (outcome !== "unknown") return outcome;
    await sleep(pollMs);
  }
  return "unknown";
}
