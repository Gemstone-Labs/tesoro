import type { ClusterId } from "@/lib/cluster-settings";
import { diditKycProvider } from "./didit";
import { testKycProvider, type KycProvider } from "./provider";

/**
 * The ID check `KYC_PROVIDER` names, or null when unset (off: every route answers "not available yet"):
 * - `didit` (founders, 2026-12-13): `DIDIT_ENVIRONMENT` (`sandbox` or `live`, the Didit application the key belongs to;
 *   sandbox never on mainnet), `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID` and `DIDIT_WEBHOOK_SECRET` (the webhook
 *   destination's secret; point the destination at `/api/kyc/webhook`, event `status.updated`).
 * - `test`: the test double, with `KYC_WEBHOOK_SECRET`; refused on mainnet.
 */
export function kycProviderFromEnv(env: Record<string, string | undefined>, cluster: ClusterId, origin: string, personSecret: () => Uint8Array): KycProvider | null {
  const name = env.KYC_PROVIDER?.trim();
  if (!name) return null;
  const need = (...keys: string[]) => {
    const missing = keys.filter((k) => !env[k]?.trim());
    if (missing.length) throw new Error(`KYC_PROVIDER=${name} needs ${missing.join(", ")}`);
    return keys.map((k) => env[k]!.trim());
  };
  if (name === "didit") {
    const environment = env.DIDIT_ENVIRONMENT?.trim();
    if (environment !== "sandbox" && environment !== "live") throw new Error("KYC_PROVIDER=didit needs DIDIT_ENVIRONMENT=sandbox or live");
    if (environment === "sandbox" && cluster === "mainnet") throw new Error("Didit's sandbox cannot run on mainnet");
    const [apiKey, workflowId, webhookSecret] = need("DIDIT_API_KEY", "DIDIT_WORKFLOW_ID", "DIDIT_WEBHOOK_SECRET");
    return diditKycProvider({ apiKey, workflowId, webhookSecret, personSecret, environment });
  }
  if (name === "test") {
    if (cluster === "mainnet") throw new Error("The test ID check cannot run on mainnet");
    const [secret] = need("KYC_WEBHOOK_SECRET");
    return testKycProvider(secret, `${origin}/tournament/id-check`);
  }
  throw new Error(`KYC_PROVIDER=${name} is not a provider this server knows`);
}
