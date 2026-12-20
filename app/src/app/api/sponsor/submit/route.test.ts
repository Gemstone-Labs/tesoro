import { describe, expect, it, vi } from "vitest";

const scheduled: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (work: () => Promise<void>) => void scheduled.push(work) }));

const submit = vi.fn(async (_tx: string, _meta: string, _mac: string, schedule?: (work: () => Promise<void>) => void) => {
  await schedule?.(async () => undefined);
  return { signature: "sig" };
});
vi.mock("@/server/sponsor/env", () => ({ sponsor: () => ({ submit }) }));

describe("POST /api/sponsor/submit", () => {
  it("answers with the signature and leaves the sponsor's follow-up work to after()", async () => {
    const { POST } = await import("./route");
    const res = await POST(new Request("http://x/api/sponsor/submit", { method: "POST", body: JSON.stringify({ tx: "t", meta: "m", mac: "c" }) }));
    expect(await res.json()).toEqual({ signature: "sig" });
    expect(submit).toHaveBeenCalledWith("t", "m", "c", expect.any(Function));
    expect(scheduled).toHaveLength(1);
  });
});
