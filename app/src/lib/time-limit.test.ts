import { Keypair, PublicKey } from "@solana/web3.js";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { resetTeeAuth } from "./chain/tee-auth";

/** Nobody waits for ever: every request a Player's screen waits on ends, also when the other side takes it and never answers. */
const kp = Keypair.generate();
const signer = { publicKey: kp.publicKey, signMessage: async () => new Uint8Array(64), signTransaction: async (t: unknown) => t, signSerialized: async (b: Uint8Array) => b } as never;
const noToken = async () => null;
const token = { token: "t", expiresAt: 4_000_000_000_000 };
const store = { getItem: () => JSON.stringify(token), setItem: () => undefined };

/** Each step runs with every request left without an answer. */
const asks: Record<string, () => Promise<unknown>> = {
  "whether the sponsor pays": async () => (await import("./chain/sponsor-client")).sponsorStatus(),
  "whether entries are open": async () => (await import("./chain/sponsor-client")).entriesStatus(),
  "a sponsored transaction's build": async () => (await import("./chain/sponsor-client")).sponsorBuild(signer, noToken, []),
  "a sponsored transaction's send": async () => (await import("./chain/sponsor-client")).sponsorSubmit("", { message: Buffer.from("gAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "base64").toString("base64"), meta: "", mac: "" }),
  "what became of a sent transaction": async () => (await (await import("./chain/sponsor-client")).sentOutcome({ tx: "", meta: "", mac: "" }, 30_000)).outcome === "unknown" && Promise.reject(new Error("no answer")),
  "the 18+ confirmation": async () => (await import("./chain/age-client")).ageCall("status", signer, noToken),
  "test USDC": async () => (await import("./wallet/test-usdc")).topUpForPurchase(PublicKey.default, 1n),
  "an Invite": async () => (await import("./chain/invite-client")).redeemInviteTx(signer, noToken, "code"),
  "the ID check": async () => (await import("./tournament/claim-client")).startIdCheck(signer, noToken),
  "who waits in the Queue": async () => (await (await import("./chain/presence")).freshLeases(["match"])) ?? Promise.reject(new Error("no answer")),
  "a finished Match": async () => (await (await import("./chain/read")).fetchClosedMatch("match", null)) ?? Promise.reject(new Error("no answer")),
  "the rollup's sign-in": async () => (await import("./chain/tee-auth")).teeLogin("https://rollup.test", PublicKey.default, async (m) => m),
  "a rollup read": async () => {
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("window", { localStorage: store });
    return (await (await import("./chain/tee-auth")).openTeeConnection("https://rollup.test", "wss://rollup.test", PublicKey.default, async (m) => m)).getAccountInfo(PublicKey.default);
  },
  "a base-layer read": async () => (await import("./chain/client")).getChain().base.getAccountInfo(PublicKey.default),
};

beforeAll(async () => {
  await Promise.all([import("./chain/sponsor-client"), import("./chain/age-client"), import("./wallet/test-usdc"), import("./chain/invite-client"), import("./tournament/claim-client"), import("./chain/presence"), import("./chain/read"), import("./chain/client")]);
}, 60_000);
beforeEach(() => {
  vi.useFakeTimers();
  resetTeeAuth();
  vi.stubGlobal("fetch", (_url: unknown, init?: RequestInit) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(Object.keys(asks))("%s: gives up in under a minute when nobody answers", async (name) => {
  let ended = "still waiting";
  void asks[name]().then(() => (ended = "answered"), () => (ended = "gave up"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ended).toBe("gave up");
});
