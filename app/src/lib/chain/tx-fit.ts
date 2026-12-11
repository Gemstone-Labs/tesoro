import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, VersionedTransaction, type AccountInfo, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { checkedV0, fitsTx, sizeOf } from "./tx-size";

/** Reading accounts in order, and whether instructions fit one transaction (and what a simulation says they cost). Pure of the program. */

export type Info = AccountInfo<Buffer> | null;

/** Reads accounts in order; `null` for one that does not exist. */
export interface Reader {
  many(keys: PublicKey[]): Promise<Info[]>;
}

/** A Reader over a connection, in batches of 100 (the RPC limit). */
export function connReader(conn: Pick<Connection, "getMultipleAccountsInfo">): Reader {
  return {
    async many(keys) {
      const out: Info[] = [];
      for (let i = 0; i < keys.length; i += 100) out.push(...((await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")) as Info[]));
      return out;
    },
  };
}

// ---- Does it fit one transaction -----------------------------------------------------------------------------------

export { MAX_TX_BYTES, MAX_TX_ACCOUNTS as MAX_ACCOUNTS } from "./tx-size";

/** What sizing a transaction needs to know: the compute limit it asks for and the lookup tables it compiles with. */
export interface FitOpts {
  units?: number;
  tables?: AddressLookupTableAccount[];
}

const withUnits = (ixs: TransactionInstruction[], opts: FitOpts) => (opts.units ? [ComputeBudgetProgram.setComputeUnitLimit({ units: opts.units }), ...ixs] : ixs);

/** The v0 transaction of `ixs`; refused (`TxTooLarge`, naming the instructions) when it would not fit. */
export function compileTx(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[], opts: FitOpts = {}): VersionedTransaction {
  return new VersionedTransaction(checkedV0(payer, blockhash, withUnits(ixs, opts), opts.tables));
}

/** Serialized size in bytes with every signature, as the network counts it. */
export const wireSize = (payer: PublicKey, ixs: TransactionInstruction[], opts: FitOpts = {}): number => sizeOf(payer, withUnits(ixs, opts), opts).bytes;

/** Accounts a compiled transaction names, counting those read through lookup tables. */
export const accountCount = (payer: PublicKey, ixs: TransactionInstruction[], opts: FitOpts = {}): number => sizeOf(payer, withUnits(ixs, opts), opts).accounts;

/** True when `ixs` fit one transaction: at most 1,232 bytes and 64 accounts. */
export const fits = (payer: PublicKey, ixs: TransactionInstruction[], opts: FitOpts = {}) => fitsTx(payer, withUnits(ixs, opts), opts);

/** Compute units of a simulation, or null when it failed: a chunk that fails early uses little and must not look small. */
export const unitsOf = (res: { err: unknown; unitsConsumed?: number }): number | null => (res.err ? null : (res.unitsConsumed ?? null));

/** Compute units `ixs` use when simulated with `payer` as fee payer (no signature checked), or null when unknown. */
export async function simulatedUnits(conn: Pick<Connection, "getLatestBlockhash" | "simulateTransaction">, payer: PublicKey, ixs: TransactionInstruction[], opts: FitOpts = {}): Promise<number | null> {
  try {
    const { blockhash } = await conn.getLatestBlockhash();
    return unitsOf((await conn.simulateTransaction(compileTx(payer, blockhash, ixs, opts), { sigVerify: false })).value);
  } catch {
    return null;
  }
}
