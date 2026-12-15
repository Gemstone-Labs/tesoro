import { beforeEach, describe, expect, it, vi } from "vitest";

const chain = vi.hoisted(() => ({ snapshot: null as unknown, loading: false, error: null as string | null, refresh: async () => true }));
vi.mock("./auth/context", () => ({ useAuth: () => ({ status: "signed-in", email: null, addresses: { solana: "Ana" } }) }));
vi.mock("./chain/ChainDataProvider", () => ({ useChainData: () => chain }));
const { useAccount } = await import("./account");

const snapshot = { wallet: { usdo: 12_500_000n }, matches: [], funded: [] };

describe("useAccount's read failure", () => {
  beforeEach(() => {
    chain.snapshot = null;
    chain.error = null;
  });

  it("reports a failed first read as both the error and a failed read", () => {
    chain.error = "The network didn't answer.";
    const a = useAccount();
    expect(a.error).toBe("The network didn't answer.");
    expect(a.readFailed).toBe(true);
  });

  it("still reports a failed read when an earlier snapshot is held, so money screens drop it", () => {
    chain.snapshot = snapshot;
    chain.error = "The network didn't answer.";
    const a = useAccount();
    expect(a.error).toBeNull();
    expect(a.wallet).toBeNull();
    expect(a.readFailed).toBe(true);
  });

  it("clears once a read succeeds", () => {
    chain.snapshot = snapshot;
    chain.error = "Read failed";
    expect(useAccount().wallet).toBeNull();
    chain.snapshot = { ...snapshot, wallet: { usdo: 400_000n } };
    chain.error = null;
    expect(useAccount().wallet?.usdo).toBe(400_000n);
    expect(useAccount().readFailed).toBe(false);
  });
});
