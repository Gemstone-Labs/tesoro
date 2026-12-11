import type { AccountInfo, Connection, PublicKey } from "@solana/web3.js";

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
