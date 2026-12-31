import { Connection, type ConnectionConfig } from "@solana/web3.js";
import { fetchInTime } from "../time-limit";

/** An RPC connection on which no call waits for ever. The one way the app opens one (eslint refuses `new Connection`). */
export const openConnection = (url: string, config: ConnectionConfig = {}): Connection => new Connection(url, { commitment: "confirmed", fetch: (input, init) => fetchInTime(input as RequestInfo, init as RequestInit), ...config });
