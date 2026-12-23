import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/sponsor/entries/route";
import { entriesClosed } from "./entries-switch";

describe("the entries switch", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is closed only by TESORO_ENTRIES_CLOSED=1", () => {
    expect([entriesClosed({} as NodeJS.ProcessEnv), entriesClosed({ TESORO_ENTRIES_CLOSED: "0" } as unknown as NodeJS.ProcessEnv), entriesClosed({ TESORO_ENTRIES_CLOSED: "1" } as unknown as NodeJS.ProcessEnv)]).toEqual([false, false, true]);
  });

  it("the route answers from the switch alone, with no relayer key or RPC configured, and is never cached", async () => {
    vi.stubEnv("TESORO_RELAYER_SECRET_KEY", "");
    vi.stubEnv("TESORO_ENTRIES_CLOSED", "");
    const open = GET();
    expect([open.status, await open.json(), open.headers.get("cache-control")]).toEqual([200, { closed: false }, "no-store"]);
    vi.stubEnv("TESORO_ENTRIES_CLOSED", "1");
    expect(await GET().json()).toEqual({ closed: true });
  });
});
