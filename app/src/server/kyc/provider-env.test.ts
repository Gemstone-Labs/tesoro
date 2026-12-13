import { describe, expect, it } from "vitest";
import type { ClusterId } from "@/lib/cluster-settings";
import { kycProviderFromEnv } from "./provider-env";

const secret = () => new Uint8Array(32);
const choose = (env: Record<string, string | undefined>, cluster: ClusterId = "test") => kycProviderFromEnv(env, cluster, "https://app.test", secret);
const didit = { KYC_PROVIDER: "didit", DIDIT_API_KEY: "k", DIDIT_WORKFLOW_ID: "wf", DIDIT_WEBHOOK_SECRET: "s" };

describe("choosing the ID check from the server's env", () => {
  it("is off when no provider is set", () => {
    expect(choose({})).toBeNull();
    expect(choose({ KYC_PROVIDER: " " })).toBeNull();
  });

  it("runs Didit's sandbox or live application, never the sandbox on mainnet", () => {
    expect(choose({ ...didit, DIDIT_ENVIRONMENT: "sandbox" })?.name).toBe("didit-sandbox");
    expect(choose({ ...didit, DIDIT_ENVIRONMENT: "live" })?.name).toBe("didit");
    expect(choose({ ...didit, DIDIT_ENVIRONMENT: "live" }, "mainnet")?.name).toBe("didit");
    expect(() => choose({ ...didit, DIDIT_ENVIRONMENT: "sandbox" }, "mainnet")).toThrow(/mainnet/);
    expect(() => choose({ ...didit, DIDIT_ENVIRONMENT: "staging" })).toThrow(/DIDIT_ENVIRONMENT/);
    expect(() => choose({ KYC_PROVIDER: "didit", DIDIT_API_KEY: "k", DIDIT_ENVIRONMENT: "sandbox" })).toThrow(/DIDIT_WORKFLOW_ID, DIDIT_WEBHOOK_SECRET/);
  });

  it("keeps the test double off mainnet, and refuses a provider it does not know", () => {
    expect(choose({ KYC_PROVIDER: "test", KYC_WEBHOOK_SECRET: "s" })?.name).toBe("test");
    expect(() => choose({ KYC_PROVIDER: "test", KYC_WEBHOOK_SECRET: "s" }, "mainnet")).toThrow(/mainnet/);
    expect(() => choose({ KYC_PROVIDER: "test" })).toThrow(/KYC_WEBHOOK_SECRET/);
    expect(() => choose({ KYC_PROVIDER: "persona" })).toThrow(/persona/);
  });
});
