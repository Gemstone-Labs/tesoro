import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/sponsor/purchases/route";
import { purchasesClosed } from "./purchases-switch";

describe("the purchases switch", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is closed only by TESORO_PURCHASES_CLOSED=1", () => {
    const at = (value?: string) => purchasesClosed({ TESORO_PURCHASES_CLOSED: value } as unknown as NodeJS.ProcessEnv);
    expect([at(), at(""), at("0"), at("1")]).toEqual([false, false, false, true]);
  });

  it("the route answers from the switch alone, with no relayer key configured, and is never cached", async () => {
    vi.stubEnv("TESORO_RELAYER_SECRET_KEY", "");
    vi.stubEnv("TESORO_PURCHASES_CLOSED", "");
    const open = GET();
    expect([open.status, await open.json(), open.headers.get("cache-control")]).toEqual([200, { closed: false }, "no-store"]);
    vi.stubEnv("TESORO_PURCHASES_CLOSED", "1");
    expect(await GET().json()).toEqual({ closed: true });
  });

  it("the entries switch does not close purchases, nor this one entries", async () => {
    const entries = await import("@/app/api/sponsor/entries/route");
    vi.stubEnv("TESORO_ENTRIES_CLOSED", "1");
    expect(await GET().json()).toEqual({ closed: false });
    vi.stubEnv("TESORO_ENTRIES_CLOSED", "");
    vi.stubEnv("TESORO_PURCHASES_CLOSED", "1");
    expect(await entries.GET().json()).toEqual({ closed: false });
  });
});
