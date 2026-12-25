import { describe, expect, it, vi } from "vitest";

const scheduled: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (work: () => Promise<void>) => void scheduled.push(work) }));

const submit = vi.fn(async (_tx: string, _meta: string, _mac: string, schedule?: (work: () => Promise<void>) => void) => {
  await schedule?.(async () => undefined);
  return { signature: "sig" };
});
vi.mock("@/server/sponsor/env", () => ({ sponsor: () => ({ submit }) }));

import { DemoHttpError } from "@/server/request-auth";
import { SendFailed } from "@/server/sponsor/service";
import { POST } from "./route";

const post = () => POST(new Request("http://x/api/sponsor/submit", { method: "POST", body: JSON.stringify({ tx: "t", meta: "m", mac: "c" }) }));

describe("POST /api/sponsor/submit", () => {
  it("answers with the signature and leaves the sponsor's follow-up work to after()", async () => {
    const res = await post();
    expect(await res.json()).toEqual({ signature: "sig" });
    expect(submit).toHaveBeenCalledWith("t", "m", "c", expect.any(Function));
    expect(scheduled).toHaveLength(1);
  });

  it("says a transaction was never sent only when it is sure: the page may then pay for its own copy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [e, status, sent] of [
      [new DemoHttpError(429, "account-limit", "limit"), 429, false],
      [new SendFailed("Transaction failed: refused", true), 502, false],
      [new SendFailed("Transaction failed: not confirmed in time", false), 502, undefined],
      [new Error("database gone after the send"), 500, undefined],
    ] as const) {
      submit.mockRejectedValueOnce(e);
      const res = await post();
      expect([res.status, (await res.json()).sent], e.message).toEqual([status, sent]);
    }
  });
});
