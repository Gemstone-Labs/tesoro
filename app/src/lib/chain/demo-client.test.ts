import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sol = vi.hoisted(() => ({ lamports: 0 }));
vi.mock("./client", () => ({ getChain: () => ({ base: { getBalance: async () => sol.lamports } }) }));
import { DemoError, ensureSol } from "./demo-client";

const signer = { publicKey: PublicKey.default, signMessage: async () => new Uint8Array(64) } as never;
beforeEach(() => {
  vi.useFakeTimers();
  sol.lamports = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const fund = async () => {
  const got = ensureSol(signer, async () => null, 100).then(() => "funded", (e: Error) => e);
  await vi.runAllTimersAsync();
  return got;
};

it("the SOL arrived and only the reply was lost: the Player's step goes on", async () => {
  vi.stubGlobal("fetch", async () => {
    sol.lamports = 200;
    throw new TypeError("Failed to fetch");
  });
  expect(await fund()).toBe("funded");
});
it("no reply and no SOL: the Player hears about the lost reply", async () => {
  vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
  expect(await fund()).toBeInstanceOf(TypeError);
});
it("a refusal is told at once", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "Try again tomorrow.", code: "rate-limited" }, { status: 429 }));
  expect(await fund()).toBeInstanceOf(DemoError);
});
