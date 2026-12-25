import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CLUSTERS } from "@/lib/cluster-settings";

vi.mock("server-only", () => ({}));

beforeEach(() => {
  for (const name of ["TESORO_CLUSTER", "NEXT_PUBLIC_TESORO_CLUSTER", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "KYC_PROVIDER"]) vi.stubEnv(name, "");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("the running server signs a claim only on a named cluster whose RPC is on that network", async () => {
  const { kycDeps } = await import("./env");
  const deps = kycDeps("https://app.example");
  /** `url`: the check of each RPC is remembered, so each case has its own. */
  const on = (url: string, genesis: string) => {
    vi.stubEnv("TESORO_BASE_RPC", url);
    vi.stubGlobal("fetch", async () => Response.json({ jsonrpc: "2.0", id: 1, result: genesis }));
  };
  on("https://right.example", CLUSTERS.test.solana.genesisHash);
  await expect(deps.confirmNetwork()).resolves.toBeUndefined();
  on("https://wrong.example", CLUSTERS.mainnet.solana.genesisHash);
  await expect(deps.confirmNetwork()).rejects.toMatchObject({ status: 503, code: "wrong-cluster" });
  on("https://right.example", CLUSTERS.test.solana.genesisHash);
  vi.stubEnv("NODE_ENV", "production");
  await expect(deps.confirmNetwork()).rejects.toMatchObject({ status: 503, code: "cluster-not-named" });
  vi.stubEnv("TESORO_CLUSTER", "test");
  await expect(deps.confirmNetwork()).resolves.toBeUndefined();
});
