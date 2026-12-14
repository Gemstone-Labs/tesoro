import { afterEach, describe, expect, it, vi } from "vitest";

async function load(dev: boolean) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_DEV_WALLET", dev ? "1" : "");
  return (await import("./board-target")).boardTarget;
}

describe("boardTarget", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads the rehearsal's pinned car in dev builds", async () => {
    const boardTarget = await load(true);
    expect(boardTarget("boardTarget=23%3Asaved")).toBe("23:saved");
    expect(boardTarget("")).toBeNull();
  });

  it("ignores it in real builds, so a shared link never blocks a Player's Board", async () => {
    const boardTarget = await load(false);
    expect(boardTarget("boardTarget=23%3Asaved")).toBeNull();
    expect(boardTarget("boardTarget=")).toBeNull();
  });
});
