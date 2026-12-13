import { describe, expect, it } from "vitest";
import { testDb } from "../history/test-db";
import { MemoryKycStore, rpcKycStore, type KycStore } from "./store";

const stores: [string, () => Promise<KycStore>][] = [
  ["memory", async () => new MemoryKycStore()],
  ["Postgres (migration 0032)", async () => rpcKycStore((await testDb()).rpc)],
];

describe.each(stores)("the ID check store: %s", (_, make) => {
  it("records a verified person for the session's wallet, once", async () => {
    const s = await make();
    await s.putSession("sess-1", "wallet-a", "test");
    expect(await s.session("sess-1")).toEqual({ wallet: "wallet-a", status: "pending", verified: false });
    expect(await s.result("sess-1", "rejected", null, null)).toBe("wallet-a");
    expect(await s.identity("wallet-a", "test")).toBeNull();
    expect(await s.result("sess-1", "verified", "person-1", null)).toBe("wallet-a");
    expect(await s.identity("wallet-a", "test")).toBe("person-1");
    await s.putSession("sess-2", "wallet-a", "test");
    await s.result("sess-2", "verified", "person-2", null);
    expect(await s.identity("wallet-a", "test")).toBe("person-1");
    expect(await s.session("sess-2")).toEqual({ wallet: "wallet-a", status: "verified", verified: true });
  });

  it("withdraws a wallet's identity when the provider revokes the check it came from, until a fresh check passes", async () => {
    const s = await make();
    await s.putSession("sess-1", "wallet-a", "didit");
    await s.result("sess-1", "verified", "person-1", 1_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-1");

    // A later failed check of the same wallet withdraws nothing; the provider revoking the verifying check does.
    await s.putSession("sess-2", "wallet-a", "didit");
    await s.result("sess-2", "rejected", null, 2_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-1");
    await s.result("sess-1", "rejected", null, 3_000);
    expect(await s.identity("wallet-a", "didit")).toBeNull();
    expect(await s.session("sess-1")).toEqual({ wallet: "wallet-a", status: "rejected", verified: false });

    // A fresh check verifies the wallet again, as whoever passed it.
    await s.putSession("sess-3", "wallet-a", "didit");
    await s.result("sess-3", "verified", "person-3", 4_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-3");
    // The provider restoring the old check does not take the wallet back from the fresh one.
    await s.result("sess-1", "verified", "person-1", 5_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-3");
  });

  it("names a wallet by the check that has stood longest: a second check passed meanwhile takes over a revoked first", async () => {
    const s = await make();
    await s.putSession("sess-1", "wallet-a", "didit");
    await s.putSession("sess-2", "wallet-a", "didit");
    await s.result("sess-1", "verified", "person-1", 1_000);
    await s.result("sess-2", "verified", "person-2", 2_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-1");
    await s.result("sess-1", "rejected", null, 3_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-2");
    expect(await s.session("sess-1")).toEqual({ wallet: "wallet-a", status: "rejected", verified: true });
  });

  it("keeps one provider's identities apart from another's: an earlier test check never shadows a Didit one", async () => {
    const s = await make();
    await s.putSession("sess-1", "wallet-a", "test");
    await s.putSession("sess-2", "wallet-a", "didit-sandbox");
    await s.result("sess-1", "verified", "person-1", 1_000);
    expect(await s.identity("wallet-a", "didit-sandbox")).toBeNull();
    expect(await s.session("sess-2")).toEqual({ wallet: "wallet-a", status: "pending", verified: false });
    await s.result("sess-2", "verified", "person-2", 2_000);
    expect(await s.identity("wallet-a", "didit-sandbox")).toBe("person-2");
    expect(await s.identity("wallet-a", "test")).toBe("person-1");
  });

  it("ignores a provider event older than the last one it applied to the session, and applies a repeat harmlessly", async () => {
    const s = await make();
    await s.putSession("sess-1", "wallet-a", "didit");
    await s.result("sess-1", "rejected", null, 2_000);
    expect(await s.result("sess-1", "verified", "person-1", 1_000)).toBe("wallet-a");
    expect(await s.identity("wallet-a", "didit")).toBeNull();
    expect((await s.session("sess-1"))?.status).toBe("rejected");

    await s.result("sess-1", "verified", "person-1", 3_000);
    await s.result("sess-1", "verified", "person-1", 3_000);
    expect(await s.identity("wallet-a", "didit")).toBe("person-1");
    await s.result("sess-1", "pending", null, 2_500);
    expect(await s.identity("wallet-a", "didit")).toBe("person-1");
  });

  it("issues a person's nullifier for a Tournament once, and keeps it", async () => {
    const s = await make();
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    expect(await s.nullifier("test", "person-1", 4n, a)).toBe(a);
    expect(await s.nullifier("test", "person-1", 4n, b)).toBe(a);
    expect(await s.nullifier("test", "person-1", 5n, b)).toBe(b);
    expect(await s.nullifier("other", "person-1", 4n, b)).toBe(b);
  });

  it("knows no session it did not start, and refuses a verified result without a person", async () => {
    const s = await make();
    expect(await s.result("nope", "verified", "p", null)).toBeNull();
    expect(await s.session("nope")).toBeNull();
    await s.putSession("sess-3", "wallet-b", "test");
    await expect(s.result("sess-3", "verified", null, null)).rejects.toThrow();
  });
});
