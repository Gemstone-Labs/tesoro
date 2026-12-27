import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/sponsor/purchases/route";
import { purchasesClosed } from "./purchases-switch";

describe("the purchases switch", () => {
  afterEach(() => vi.unstubAllEnvs());

  const at = (value?: string) => purchasesClosed({ TESORO_PURCHASES_CLOSED: value } as unknown as NodeJS.ProcessEnv);

  it("closes on 1, true, on and yes, and stays open when unset or on 0, false, off and no, whatever the capitals and spaces", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const value of ["1", " 1", "1\n", "true", "TRUE", "on", "Yes "]) expect(at(value), JSON.stringify(value)).toBe(true);
    for (const value of [undefined, "", "  ", "0", "false", "False", "off", " no"]) expect(at(value), JSON.stringify(value)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("closes on anything else too, since whoever set it meant to stop sales, and says so once, without the value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect([at("closed"), at("ture"), at("2")]).toEqual([true, true, true]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("TESORO_PURCHASES_CLOSED");
    warn.mockRestore();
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
