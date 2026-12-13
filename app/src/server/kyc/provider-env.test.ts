import { describe, expect, it } from "vitest";
import { kycProviderFromEnv } from "./provider-env";

const secret = () => new Uint8Array(32);
const choose = (env: Record<string, string | undefined>, cluster = "devnet") => kycProviderFromEnv(env, cluster, "https://app.test", secret);
const didit = { KYC_PROVIDER: "didit", DIDIT_API_KEY: "k", DIDIT_WORKFLOW_ID: "wf", DIDIT_WEBHOOK_SECRET: "s" };

describe("choosing the ID check from the server's env", () => {
  it("is off when no provider is set", () => {
    expect(choose({})).toBeNull();
    expect(choose({ KYC_PROVIDER: " " })).toBeNull();
  });

  it("runs Didit when it has its key, workflow and webhook secret", () => {
    expect(choose(didit)?.name).toBe("didit");
    expect(choose(didit, "mainnet")?.name).toBe("didit");
    expect(() => choose({ KYC_PROVIDER: "didit", DIDIT_API_KEY: "k" })).toThrow(/DIDIT_WORKFLOW_ID.*DIDIT_WEBHOOK_SECRET/);
  });

  it("keeps the test double off mainnet, and refuses a provider it does not know", () => {
    expect(choose({ KYC_PROVIDER: "test", KYC_WEBHOOK_SECRET: "s" })?.name).toBe("test");
    expect(() => choose({ KYC_PROVIDER: "test", KYC_WEBHOOK_SECRET: "s" }, "mainnet")).toThrow(/mainnet/);
    expect(() => choose({ KYC_PROVIDER: "test" })).toThrow(/KYC_WEBHOOK_SECRET/);
    expect(() => choose({ KYC_PROVIDER: "persona" })).toThrow(/persona/);
  });
});
