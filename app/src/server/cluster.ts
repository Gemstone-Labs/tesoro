import { CLUSTERS, activeCluster, type ClusterSettings } from "@/lib/cluster-settings";
import { DemoHttpError } from "./request-auth";
import { fetchInTime } from "@/lib/time-limit";

/**
 * Check the active Solana cluster at startup and before spending from server keys. Cache a mismatch and retry an unreachable RPC.
 */
export const DEVNET_GENESIS = CLUSTERS.test.solana.genesisHash;

type Check = { ok: true } | { ok: false; reason: string };

async function rpc(doFetch: typeof fetch, url: string, method: string): Promise<unknown> {
  const res = await doFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${method}: status ${res.status}`);
  const body = (await res.json()) as { result?: unknown };
  if (body.result === undefined) throw new Error(`${method}: no result`);
  return body.result;
}

export function createClusterGuard(doFetch: typeof fetch = fetchInTime, cluster: ClusterSettings = activeCluster()) {
  const checks = new Map<string, Promise<Check>>();

  function check(key: string, run: () => Promise<Check>): Promise<Check> {
    let p = checks.get(key);
    if (!p) {
      p = run().catch((e: unknown) => {
        checks.delete(key);
        return { ok: false as const, reason: `unreachable (${e instanceof Error ? e.message : String(e)})` };
      });
      checks.set(key, p);
    }
    return p;
  }

  const solana = (url: string) =>
    check(`${cluster.id}:solana:${url}`, async () => {
      const genesis = await rpc(doFetch, url, "getGenesisHash");
      return genesis === cluster.solana.genesisHash ? { ok: true } : { ok: false, reason: `genesis ${String(genesis)} is not ${cluster.solana.label}` };
    });

  return { solana, cluster };
}

type Guard = ReturnType<typeof createClusterGuard>;

/**
 * One guard per process, shared by the instrumentation hook and the route bundles. It returns plain
 * results: the error is thrown below, so routes see their own bundle's DemoHttpError.
 */
const g = globalThis as { __tesoroClusterGuard?: Guard };
export const clusterGuard = (g.__tesoroClusterGuard ??= createClusterGuard());

async function refuseUnless(check: Promise<Check>, what: string) {
  if (!(await check).ok) throw new DemoHttpError(503, "wrong-cluster", `This server only funds ${what}.`);
}
export const requireSolana = (url: string, guard: Guard = clusterGuard) => refuseUnless(guard.solana(url), guard.cluster.solana.fundsLabel);
/** Older names for the same checks; they follow the active cluster. */
export const requireDevnet = requireSolana;

interface NamedEnv {
  NODE_ENV?: string;
  TESORO_CLUSTER?: string;
  NEXT_PUBLIC_TESORO_CLUSTER?: string;
}
/** Written out in full: Next inlines the public name only then. */
const namedEnv = (): NamedEnv => ({ NODE_ENV: process.env.NODE_ENV, TESORO_CLUSTER: process.env.TESORO_CLUSTER, NEXT_PUBLIC_TESORO_CLUSTER: process.env.NEXT_PUBLIC_TESORO_CLUSTER });

/**
 * Before the server signs a claim: its RPC must be on the active cluster's network, and a production build must name that
 * cluster (elsewhere an unset name means test). Two names that disagree are refused.
 */
export async function requireNamedNetwork(url: string, env: NamedEnv = namedEnv(), guard: Guard = clusterGuard): Promise<void> {
  const names = new Set([env.TESORO_CLUSTER, env.NEXT_PUBLIC_TESORO_CLUSTER].map((n) => n?.trim()).filter(Boolean));
  const refuse = (code: string, why: string) => {
    console.error(`[cluster] claim signing refused: ${why}`);
    return new DemoHttpError(503, code, "Prize claims are not available right now. Try again later.");
  };
  if (names.size > 1) throw refuse("cluster-not-named", "TESORO_CLUSTER and NEXT_PUBLIC_TESORO_CLUSTER disagree");
  if (names.size === 0 && env.NODE_ENV === "production") throw refuse("cluster-not-named", "TESORO_CLUSTER is not set");
  const network = await guard.solana(url);
  if (!network.ok) throw refuse("wrong-cluster", `the RPC's ${network.reason}`);
}

/**
 * The SOL top-ups are test-mode helpers: on the mainnet cluster the Player
 * pays their own fees, whichever relayer keys the host happens to hold (a copied test env must not
 * turn the routes into a faucet of real money).
 */
export function requireTestMode(cluster: ClusterSettings = activeCluster()) {
  if (cluster.id === "mainnet") throw new DemoHttpError(403, "player-pays-gas", "On mainnet you pay your own gas and the cross-chain fee.");
}
