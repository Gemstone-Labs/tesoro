import { CLUSTERS, resolveCluster, type ClusterSettings } from "../../app/src/lib/cluster-settings.ts";

/** The keeper's cluster: TESORO_CLUSTER, default test. An unknown value throws. */
export const keeperCluster = (env: NodeJS.ProcessEnv = process.env): ClusterSettings => resolveCluster(env.TESORO_CLUSTER);

/** Test-mode values, kept under their old names. */
export const DEVNET_GENESIS = CLUSTERS.test.solana.genesisHash;

/** Throws unless the RPC behind `conn` serves the cluster's Solana network. */
export async function assertSolana(conn: { getGenesisHash(): Promise<string> }, label: string, cluster: ClusterSettings = keeperCluster()): Promise<void> {
  const hash = await conn.getGenesisHash();
  if (hash !== cluster.solana.genesisHash) throw new Error(`${label} RPC is not ${cluster.solana.label} (genesis ${hash}); the keeper runs on ${cluster.solana.label} only`);
}

/** Older name for the same check; it follows the active cluster. */
export const assertDevnet = assertSolana;

/** The RPC a one-off script uses: `RPC_URL`, else the cluster's public default (test mode only; mainnet must set it). */
export function scriptRpc(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.RPC_URL || keeperCluster(env).solana.defaultRpc;
  if (!url) throw new Error("RPC_URL is not set; mainnet has no default RPC");
  return url;
}
