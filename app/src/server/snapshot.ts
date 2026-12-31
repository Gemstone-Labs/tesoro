import { Connection, PublicKey } from "@solana/web3.js";
import { BlockPuzzleChain } from "@/games/block-puzzle/chain";
import { readAccountState, type StateSource } from "@/lib/chain/account-state";
import { baseRpc } from "@/lib/chain/rpc-config";
import { encodeState } from "@/lib/chain/snapshot-wire";
import { openConnection } from "@/lib/chain/connection";

export type SnapshotDeps = { connection: Pick<Connection, "getMultipleAccountsInfo" | "getBalance"> };

/** The Account's state for the app: the same read the browser makes, on the server's RPC. */
export function serverStateSource(deps: SnapshotDeps): StateSource {
  return {
    infos: async (keys) => (await deps.connection.getMultipleAccountsInfo(keys, "confirmed")) as never,
    balance: (authority) => deps.connection.getBalance(authority, "confirmed"),
  };
}

let conn: Connection | null = null;
const connection = () => (conn ??= openConnection(baseRpc(process.env.TESORO_BASE_RPC)));

/** JSON for `/api/account/<authority>`. */
export async function getAccountState(authority: PublicKey, deps: SnapshotDeps = { connection: connection() }): Promise<unknown> {
  const state = await readAccountState(serverStateSource(deps), authority, BlockPuzzleChain.coreAccount(authority));
  return encodeState(state);
}
