import { describe, expect, it, vi } from "vitest";
import { NameCache, parseRequest, resolveNames, safeImageUrl, type NameSources } from "./names";

const W1 = "11111111111111111111111111111112";
const W2 = "So11111111111111111111111111111111111111112";

function sources(over: Partial<NameSources> = {}): NameSources {
  return {
    solPrimary: vi.fn(async (ws: { toBase58(): string }[]) => ws.map((w) => (w.toBase58() === W1 ? "ana" : undefined))),
    ...over,
  };
}

describe("resolveNames", () => {
  it("returns names with suffixes and caches", async () => {
    const s = sources();
    const cache = new NameCache();
    const req = { solana: [W1, W2] };
    const out = await resolveNames(req, s, cache);
    expect(out.solana[W1]).toEqual({ name: "ana.sol", avatar: null });
    expect(out.solana[W2]).toBeNull();
    await resolveNames(req, s, cache);
    expect(s.solPrimary).toHaveBeenCalledTimes(1);
  });

  it("treats a failing registry as no name, and retries soon", async () => {
    const s = sources({ solPrimary: vi.fn().mockRejectedValue(new Error("rpc")) });
    const cache = new NameCache();
    const out = await resolveNames({ solana: [W1] }, s, cache, 1000);
    expect(out.solana[W1]).toBeNull();
    await resolveNames({ solana: [W1] }, s, cache, 1000 + 31_000);
    expect(s.solPrimary).toHaveBeenCalledTimes(2);
  });

  it("refuses names with odd characters", async () => {
    const s = sources({ solPrimary: vi.fn(async () => ["a b<script>"]) });
    const out = await resolveNames({ solana: [W1] }, s, new NameCache());
    expect(out.solana[W1]).toBeNull();
  });
});

describe("parseRequest", () => {
  it("accepts addresses, normalises and dedupes", () => {
    expect(parseRequest({ solana: [W1, W1] })).toEqual({ solana: [W1] });
  });
  it("rejects malformed input", () => {
    expect(parseRequest(null)).toBeNull();
    expect(parseRequest({ solana: ["nope"] })).toBeNull();
    expect(parseRequest({ solana: Array(51).fill(W1) })).toBeNull();
  });
});

describe("safeImageUrl", () => {
  it("allows https only", () => {
    expect(safeImageUrl("https://a.b/c.png")).toBe("https://a.b/c.png");
    for (const bad of ["http://a.b/c.png", "javascript:alert(1)", "data:image/png;base64,AA", "ipfs://x", "", 5]) expect(safeImageUrl(bad)).toBeNull();
  });
});
