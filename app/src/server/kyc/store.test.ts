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
    expect(await s.result("sess-1", "rejected", null)).toBe("wallet-a");
    expect(await s.identity("wallet-a")).toBeNull();
    expect(await s.result("sess-1", "verified", "person-1")).toBe("wallet-a");
    expect(await s.identity("wallet-a")).toEqual({ person: "person-1", provider: "test" });
    await s.putSession("sess-2", "wallet-a", "test");
    await s.result("sess-2", "verified", "person-2");
    expect(await s.identity("wallet-a")).toEqual({ person: "person-1", provider: "test" });
    expect(await s.session("sess-2")).toEqual({ wallet: "wallet-a", status: "verified", verified: true });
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
    expect(await s.result("nope", "verified", "p")).toBeNull();
    expect(await s.session("nope")).toBeNull();
    await s.putSession("sess-3", "wallet-b", "test");
    await expect(s.result("sess-3", "verified", null)).rejects.toThrow();
  });
});
