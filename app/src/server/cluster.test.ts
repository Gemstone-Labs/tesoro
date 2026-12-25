import { describe, expect, it } from "vitest";
import { DEVNET_GENESIS, createClusterGuard, requireDevnet, requireNamedNetwork, requireTestMode } from "./cluster";
import { CLUSTERS } from "@/lib/cluster-settings";
import { DemoHttpError } from "./request-auth";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

function rpc(answer: (method: string) => unknown) {
  let calls = 0;
  const fetch = (async (_url: string, init: RequestInit) => {
    calls++;
    const { method } = JSON.parse(String(init.body)) as { method: string };
    const r = answer(method);
    if (r instanceof Error) throw r;
    return Response.json({ jsonrpc: "2.0", id: 1, result: r });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls: () => calls };
}

describe("cluster guard (OC-10)", () => {
  it("allows devnet, checking each RPC once", async () => {
    const up = rpc((m) => (m === "getGenesisHash" ? DEVNET_GENESIS : "0x88bb0"));
    const guard = createClusterGuard(up.fetch);
    await requireDevnet("a", guard);
    await requireDevnet("a", guard);
    expect(up.calls()).toBe(1);
  });

  it("refuses mainnet", async () => {
    const guard = createClusterGuard(rpc((m) => (m === "getGenesisHash" ? MAINNET_GENESIS : "0x1")).fetch);
    await expect(requireDevnet("m", guard)).rejects.toMatchObject({ code: "wrong-cluster", status: 503 });
    expect(await guard.solana("m")).toMatchObject({ ok: false, reason: expect.stringContaining(MAINNET_GENESIS) });
  });

  it("an unreachable RPC is refused now and asked again next time", async () => {
    let down = true;
    const up = rpc(() => (down ? new Error("ECONNREFUSED") : DEVNET_GENESIS));
    const guard = createClusterGuard(up.fetch);
    await expect(requireDevnet("x", guard)).rejects.toMatchObject({ code: "wrong-cluster" });
    down = false;
    await requireDevnet("x", guard);
    expect(up.calls()).toBe(2);
  });
});

describe("mainnet cluster guard", () => {
  const main = CLUSTERS.mainnet;
  it("accepts mainnet-beta, and refuses devnet", async () => {
    const solana = createClusterGuard(rpc(() => main.solana.genesisHash).fetch, main);
    expect(await solana.solana("a")).toEqual({ ok: true });
    expect(await createClusterGuard(rpc(() => DEVNET_GENESIS).fetch, main).solana("d")).toMatchObject({ ok: false, reason: expect.stringContaining("not Solana mainnet-beta") });
  });

  it("the same RPC is checked separately per cluster", async () => {
    const up = rpc(() => main.solana.genesisHash);
    expect(await createClusterGuard(up.fetch, main).solana("x")).toEqual({ ok: true });
    expect(await createClusterGuard(up.fetch, CLUSTERS.test).solana("x")).toMatchObject({ ok: false });
  });
});

describe("server-paid fees (audit 2026-10-16, M-1)", () => {
  it("are refused on the mainnet cluster whatever keys the host holds, and allowed in test mode", () => {
    expect(() => requireTestMode(CLUSTERS.test)).not.toThrow();
    try {
      requireTestMode(CLUSTERS.mainnet);
      throw new Error("expected a refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(DemoHttpError);
      expect((e as DemoHttpError).code).toBe("player-pays-gas");
      expect((e as DemoHttpError).status).toBe(403);
    }
  });
});

describe("signing for a network the chain cannot check", () => {
  const main = CLUSTERS.mainnet;
  const on = (genesis: string, cluster = CLUSTERS.test) => createClusterGuard(rpc(() => genesis).fetch, cluster);
  const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ status: 503, code });

  it("a production server signs only when its cluster is named, whatever its RPC is", async () => {
    await refused(requireNamedNetwork("u", { NODE_ENV: "production" }, on(DEVNET_GENESIS)), "cluster-not-named");
    await refused(requireNamedNetwork("u", { NODE_ENV: "production", TESORO_CLUSTER: " " }, on(DEVNET_GENESIS)), "cluster-not-named");
    await requireNamedNetwork("u", { NODE_ENV: "production", TESORO_CLUSTER: "test" }, on(DEVNET_GENESIS));
    await requireNamedNetwork("u", { NODE_ENV: "production", NEXT_PUBLIC_TESORO_CLUSTER: "mainnet" }, on(main.solana.genesisHash, main));
    await requireNamedNetwork("u", { NODE_ENV: "development" }, on(DEVNET_GENESIS));
  });
  it("refuses two names that disagree", async () => {
    await refused(requireNamedNetwork("u", { NODE_ENV: "production", TESORO_CLUSTER: "mainnet", NEXT_PUBLIC_TESORO_CLUSTER: "test" }, on(DEVNET_GENESIS)), "cluster-not-named");
  });
  it("refuses an RPC of another network, in development too", async () => {
    await refused(requireNamedNetwork("u", { NODE_ENV: "production", TESORO_CLUSTER: "test" }, on(MAINNET_GENESIS)), "wrong-cluster");
    await refused(requireNamedNetwork("u", { NODE_ENV: "development" }, on(MAINNET_GENESIS)), "wrong-cluster");
  });
});
