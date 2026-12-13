/** Server start: the routes that spend from server keys refuse to run unless the RPCs belong to the active cluster. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { clusterGuard } = await import("./server/cluster");
  const { baseRpc } = await import("./lib/chain/rpc-config");
  const { cluster } = clusterGuard;
  const solana = await clusterGuard.solana(baseRpc(process.env.TESORO_BASE_RPC));
  if (solana.ok) console.info(`[cluster] ${cluster.solana.serverRpcEnv} is ${cluster.solana.label}`);
  else console.error(`[cluster] SOL top-up and relay routes refused: ${cluster.solana.serverRpcEnv} ${solana.reason}`);
}
