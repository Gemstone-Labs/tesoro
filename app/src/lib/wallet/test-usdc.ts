import type { PublicKey } from "@solana/web3.js";
import { CLUSTER } from "@/lib/cluster-settings";

/** On the test network USDC is free: a purchase is topped up instead of refused (app/src/server/test-usdc.ts). */
export const FREE_TEST_USDC = CLUSTER.id === "test";

/** Asks the server to bring `wallet`'s test USDC up to `need` (base units) before a purchase; resolves once it has landed. */
export async function topUpForPurchase(wallet: PublicKey, need: bigint, doFetch: typeof fetch = fetch): Promise<void> {
  const res = await doFetch("/api/test-usdc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: wallet.toBase58(), need: need.toString() }),
  });
  if (res.ok) return;
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(json.error ?? "We couldn't add your free test USDC. Try again in a moment.");
}
