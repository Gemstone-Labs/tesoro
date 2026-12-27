import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGE_UNREAD_TEXT, AgeRequiredError } from "../age";
import { plainError } from "../errors";

/**
 * The 18+ confirmation on the page's real send paths, for an entry (`sendEntryTx`) and a purchase (`buyGemas`), with the real
 * sponsor client. Only the network is replaced (`fetch`, answering as the app's routes do), with the chain sender and the
 * wallet's SOL check.
 */
const { sendBase, sendSignedRaw, ensureSol } = vi.hoisted(() => ({ sendBase: vi.fn(), sendSignedRaw: vi.fn(), ensureSol: vi.fn(async () => undefined) }));
vi.mock("./client", () => ({ getChain: () => ({ base: {}, sendBase, sendSignedRaw }) }));
vi.mock("./demo-client", () => ({ ensureSol }));
vi.mock("./core/ix", () => ({ buyGemasIxs: () => [], cashOutIxs: () => [], createAccountIx: () => [] }));

type Answer = { status: number; body?: unknown } | "unreachable";
const relayer = Keypair.generate().publicKey;
const noToken = async () => null;
const ok = (body: unknown): Answer => ({ status: 200, body });
const refusal = (code: string, status: number): Answer => ({ status, body: { code, error: code } });
const paying = ok({ relayer: relayer.toBase58(), paused: false, low: false });
const paused = ok({ relayer: relayer.toBase58(), paused: true, low: false });
const required = refusal("age-required", 403);
const unread = refusal("age-unread", 503);
const built = ok({ message: Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64"), meta: "{}", mac: "mac" });
const signer = () => ({ publicKey: Keypair.generate().publicKey, signSerialized: async (b: Uint8Array) => b, signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) }) as never;

/** The app's routes. `calls` is every request made, the age route with its step. */
function routes(answers: Record<string, Answer>) {
  const calls: string[] = [];
  const all: Record<string, Answer> = { "/api/sponsor/entries": ok({ closed: false }), "/api/sponsor/purchases": ok({ closed: false }), "/api/sponsor/submit": ok({ signature: "sponsored-sig" }), ...answers };
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    calls.push(url === "/api/age" ? `${url} ${JSON.parse(init!.body!).step}` : url);
    const answer = all[url];
    if (!answer) throw new Error(`no route ${url}`);
    if (answer === "unreachable") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

const plan = { problem: null, quote: { amount: 10_000_000n }, freeUsdc: 0n, payWith: "usdc", maxFeeBps: 1_500 } as never;
const ways = {
  "an entry": async (s: never) => (await import("./entry")).sendEntryTx(s, noToken, async () => []).then((r) => r.sig),
  "a join": async (s: never) => (await import("./entry")).sendEntryTx(s, noToken, async () => [], { assign: true }).then((r) => r.sig),
  "a purchase": async (s: never) => (await import("../wallet/send")).buyGemas(s, noToken, { config: null, tournament: null, account: {} } as never, plan),
};

beforeEach(async () => {
  (await import("./entry")).resetRelayerCacheForTest();
  sendBase.mockReset().mockResolvedValue("self-sig");
  sendSignedRaw.mockReset().mockResolvedValue("assigned-sig");
  ensureSol.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const nothingSent = () => expect([sendBase.mock.calls.length, sendSignedRaw.mock.calls.length, ensureSol.mock.calls.length]).toEqual([0, 0, 0]);

describe("what the Player reads when their own check does not go through", () => {
  const status = { "/api/sponsor": paused } as Record<string, Answer>;
  const reads = async (s: unknown, answers: Record<string, Answer>) => {
    routes({ ...status, ...answers });
    const e = await ways["a purchase"](s as never).then(() => null, (x: unknown) => x);
    nothingSent();
    return plainError(e);
  };
  it("they declined the signature: that they cancelled it", async () => {
    const declined = async () => Promise.reject(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    expect(await reads({ ...(signer() as object), signMessage: declined }, { "/api/age": ok({ confirmed: true }) })).toBe("You cancelled the request in your wallet.");
  });
  it("their clock is off: to look at the clock", async () => {
    expect(await reads(signer(), { "/api/age": { status: 401, body: { code: "stale", error: "Request expired. Try again." } } })).toMatch(/clock/);
  });
  it("another refusal: the server's own words", async () => {
    expect(await reads(signer(), { "/api/age": { status: 401, body: { code: "signed-out", error: "Sign in to continue." } } })).toBe("Sign in to continue.");
  });
  it("no answer, or one that says nothing: that it could not be checked", async () => {
    for (const answer of ["unreachable", { status: 500, body: { error: "That didn’t go through. Try again in a moment." } }, { status: 429 }, ok({})] as Answer[]) expect(await reads(signer(), { "/api/age": answer })).toBe(AGE_UNREAD_TEXT);
  });
});

for (const [name, send] of Object.entries(ways)) {
  describe(`${name} and the 18+ confirmation`, () => {
    it("the sponsor says it is missing: the page is told to ask, and nothing is sent from the Player's own SOL", async () => {
      const calls = routes({ "/api/sponsor": paying, "/api/sponsor/build": required });
      await expect(send(signer())).rejects.toBeInstanceOf(AgeRequiredError);
      expect(calls).not.toContain("/api/sponsor/submit");
      nothingSent();
    });

    it("the sponsor cannot read it: nothing is sent and the Player is told to try again", async () => {
      routes({ "/api/sponsor": paying, "/api/sponsor/build": unread });
      await expect(send(signer())).rejects.toThrow(AGE_UNREAD_TEXT);
      nothingSent();
    });

    it("paid by the Player: the server is asked first, and nothing is sent when it is missing or cannot be read", async () => {
      for (const sponsor of [{ "/api/sponsor": paused }, { "/api/sponsor": paying, "/api/sponsor/build": refusal("account-limit", 429) }] as Record<string, Answer>[]) {
        (await import("./entry")).resetRelayerCacheForTest();
        const calls = routes({ ...sponsor, "/api/age": ok({ confirmed: false }) });
        await expect(send(signer())).rejects.toBeInstanceOf(AgeRequiredError);
        expect(calls).toContain("/api/age status");
        for (const down of ["unreachable", { status: 500 }, ok({})] as Answer[]) {
          routes({ ...sponsor, "/api/age": down });
          await expect(send(signer())).rejects.toThrow(AGE_UNREAD_TEXT);
        }
        nothingSent();
      }
    });

    it("paid by the Player who confirmed: it goes out, and the page asks the server once", async () => {
      const calls = routes({ "/api/sponsor": paused, "/api/sponsor/assign": refusal("no-table", 409), "/api/age": ok({ confirmed: true }) });
      const s = signer();
      expect(await send(s)).toBe("self-sig");
      expect(await send(s)).toBe("self-sig");
      expect(calls.filter((c) => c.startsWith("/api/age"))).toEqual(["/api/age status"]);
    });

    it("sponsored for a Player who confirmed: no question of its own", async () => {
      const calls = routes({ "/api/sponsor": paying, "/api/sponsor/build": built });
      expect(await send(signer())).toBe("sponsored-sig");
      expect(calls.some((c) => c.startsWith("/api/age"))).toBe(false);
    });

    it("a value left in this browser by the earlier version counts for nothing", async () => {
      vi.stubGlobal("localStorage", { getItem: () => "1", setItem: () => undefined });
      routes({ "/api/sponsor": paused, "/api/age": ok({ confirmed: false }) });
      await expect(send(signer())).rejects.toBeInstanceOf(AgeRequiredError);
      nothingSent();
    });
  });
}

it("a join refused for it at the table assignment is not sent alone", async () => {
  for (const [answer, says] of [[required, "18 or older"], [unread, AGE_UNREAD_TEXT]] as const) {
    (await import("./entry")).resetRelayerCacheForTest();
    routes({ "/api/sponsor": paused, "/api/age": ok({ confirmed: true }), "/api/sponsor/assign": answer });
    await expect(ways["a join"](signer())).rejects.toThrow(says);
    expect(sendBase).not.toHaveBeenCalled();
    expect(sendSignedRaw).not.toHaveBeenCalled();
  }
});

it("cashing out never asks: with the record unreachable it still goes out, sponsored or from the wallet", async () => {
  const { cashOut } = await import("../wallet/send");
  const out = { problem: null, quote: { fee: 0n, received: 1n }, amount: 1n, minReceived: 1n } as never;
  const calls = routes({ "/api/sponsor": paying, "/api/sponsor/build": built, "/api/age": "unreachable" });
  expect(await cashOut(signer(), noToken, {} as never, out)).toBe("sponsored-sig");
  const empty = routes({ "/api/sponsor": paused, "/api/sponsor/build": refusal("sponsor-empty", 503), "/api/age": "unreachable" });
  expect(await cashOut(signer(), noToken, {} as never, out)).toBe("self-sig");
  expect([...calls, ...empty].some((c) => c.startsWith("/api/age"))).toBe(false);
});
