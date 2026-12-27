import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SponsorDeps } from "./service";

vi.mock("server-only", () => ({}));

// A key of the test's own, and no database: the wiring is the real one.
beforeEach(() => {
  vi.stubEnv("TESORO_RELAYER_SECRET_KEY", JSON.stringify([...Keypair.generate().secretKey]));
  vi.stubEnv("TESORO_TABLE_OPERATOR_SECRET_KEY", "");
  vi.stubEnv("INVITE_SECRET_KEY", "");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());

it("the running server asks the stored 18+ record about each wallet, and fails when it cannot be read", async () => {
  const { sponsor } = await import("./env");
  const { ageStore } = await import("../age/env");
  const { ageConfirmed } = (sponsor() as unknown as { d: SponsorDeps }).d;
  const [ana, ben] = [Keypair.generate(), Keypair.generate()].map((k) => k.publicKey.toBase58());
  await ageStore().confirm(ana, new Date().toISOString());
  expect([await ageConfirmed(ana), await ageConfirmed(ben)]).toEqual([true, false]);
  // Production with no store set: an error, never a yes.
  vi.stubEnv("NODE_ENV", "production");
  await expect((async () => ageConfirmed(ana))()).rejects.toThrow("Age storage is not configured");
});

it("the running server refuses purchases by TESORO_PURCHASES_CLOSED, read at every request", async () => {
  const { sponsor } = await import("./env");
  const { purchasesClosed } = (sponsor() as unknown as { d: SponsorDeps }).d;
  vi.stubEnv("TESORO_PURCHASES_CLOSED", "");
  expect(purchasesClosed?.()).toBe(false);
  vi.stubEnv("TESORO_PURCHASES_CLOSED", "1");
  expect(purchasesClosed?.()).toBe(true);
});
