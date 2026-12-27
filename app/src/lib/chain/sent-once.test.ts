import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UNCONFIRMED, plainError } from "../errors";

/**
 * A free transaction is paid for once. Every step that may fall back to the Player's own SOL is run on its real send path, with
 * the real sponsor client: once the server was asked to send it, the page finds out what became of it, and nothing takes its
 * place while it can still land. Only the network is replaced (`fetch`, answering as the app's routes do), with the chain sender.
 */
const { sendBase, ensureSol, seatOf } = vi.hoisted(() => ({ seatOf: { key: null as unknown }, sendBase: vi.fn(), ensureSol: vi.fn(async () => undefined) }));
const ix = () => ({ programId: PublicKey.default, keys: [], data: Buffer.alloc(0) });
vi.mock("./client", () => {
  const builder = { accountsPartial: () => builder, instruction: async () => ix() };
  return {
    getChain: () => ({
      base: { getBalance: async () => 0, getAccountInfo: async () => ({ owner: PublicKey.default, data: Buffer.alloc(0), lamports: 1 }) },
      core: { methods: { setProfile: () => builder } },
      refundMatchIx: async () => ix(),
      sendBase,
    }),
  };
});
vi.mock("@/lib/seat/seat-key", async (orig) => ({ ...(await orig<typeof import("@/lib/seat/seat-key")>()), seatKeys: () => ({ find: async () => seatOf.key }) }));
vi.mock("./demo-client", () => ({ ensureSol }));
vi.mock("./read", async (orig) => ({ ...(await orig<typeof import("./read")>()), accountExists: async () => true }));
vi.mock("./core/ix", async (orig) => ({ ...(await orig<typeof import("./core/ix")>()), buyGemasIxs: () => [ix()], cashOutIxs: () => [ix()], createAccountIx: () => ix() }));

type Reply = { status: number; body?: unknown } | "unreachable";
/** A function is asked at the time of each call. */
type Answer = Reply | (() => Reply);
const relayer = Keypair.generate().publicKey;
const noToken = async () => null;
const ok = (body: unknown): Reply => ({ status: 200, body });
const built = ok({ message: Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64"), meta: "{}", mac: "mac" });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** `signsIn`: how long the wallet takes to sign what the server built. */
const signer = (signsIn = 0) => ({ publicKey: Keypair.generate().publicKey, signSerialized: async (b: Uint8Array) => (await pause(signsIn), b), signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) }) as never;

/** The app's routes: `submit` answers once, `outcomes` in turn (the last one from then on). */
function routes(submit: Answer, outcomes: Answer[] = [], build: Answer = built) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const asked: Answer | undefined = {
      "/api/sponsor": ok({ relayer: relayer.toBase58(), paused: false, low: false }),
      "/api/sponsor/build": build,
      "/api/sponsor/submit": submit,
      "/api/sponsor/outcome": outcomes.length > 1 ? outcomes.shift()! : outcomes[0],
      "/api/age": ok({ confirmed: true }),
      "/api/sponsor/purchases": ok({ closed: false }),
    }[url];
    const answer = typeof asked === "function" ? asked() : asked;
    if (!answer) return new Response("Not found", { status: 404 });
    if (answer === "unreachable") throw new TypeError("Failed to fetch");
    return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? {}), { status: answer.status });
  });
  return calls;
}

const plan = { problem: null, quote: { amount: 10_000_000n, received: 10_000_000n }, amount: 10_000_000n, minReceived: 1n, freeUsdc: 0n, payWith: "usdc", maxFeeBps: 1_500 } as never;
const match = `${Keypair.generate().publicKey.toBase58()}-1`;
const ways: Record<string, (s: never) => Promise<unknown>> = {
  "a purchase": async (s) => (await import("../wallet/send")).buyGemas(s, noToken, { config: null, tournament: null, account: {} } as never, plan),
  "a cash-out": async (s) => (await import("../wallet/send")).cashOut(s, noToken, {} as never, plan),
  "a cancelled Match": async (s) => (await import("./match-flow")).refundMatch(s, match, noToken),
  "a profile": async (s) => (await import("../identity/chain")).saveProfile(s, noToken, "Ana", { kind: "none" } as never),
};

/** A dropped transaction on a slow chain (0.55 s a block): over once 150 more blocks are final, 32 blocks after they are made. */
function dropped() {
  let builtAt = 0;
  const over = () => Date.now() - builtAt > (150 + 32) * 550;
  return { build: (): Reply => ((builtAt = Date.now()), built), outcome: () => ok({ outcome: over() ? "expired" : "unknown" }) };
}

const chain = (message: string): Reply => ({ status: 502, body: { code: "chain", error: `Transaction failed: ${message}` } });
/** Everything that leaves the page not knowing whether the first copy went out. */
const unknown: Record<string, Reply> = {
  "the server sent it and saw no confirmation": chain("not confirmed in time"),
  "the host cut the request off": { status: 504, body: "An error occurred" },
  "the server failed around the send": { status: 500, body: { code: "error", error: "Free transactions are unavailable." } },
  "the connection dropped": "unreachable",
};

// Loaded before the clock is faked: a page's waits run out while a first import is still being read.
beforeAll(async () => {
  await Promise.all([import("../wallet/send"), import("./match-flow"), import("../identity/chain"), import("./queue")]);
}, 60_000);
beforeEach(() => {
  vi.useFakeTimers();
  sendBase.mockReset().mockResolvedValue("own-sig");
  ensureSol.mockClear();
  seatOf.key = null;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** Runs `p` to its end through the page's waits. */
async function settle(p: Promise<unknown>) {
  const got = p.then((value) => ({ value }), (error: unknown) => ({ error }));
  await vi.runAllTimersAsync();
  return got as Promise<{ value?: unknown; error?: unknown }>;
}
/** What a waiting Player's move makes of a refund that ended so: "failed" leaves them in their Match, still looking for an older one. */
const asRefund = async (e: unknown) => (await import("./queue")).classifySend({ readMatch: async () => null, settle: async () => "unknown" }, e, match, () => false);
const neverPaidTwice = () => expect([sendBase.mock.calls.length, ensureSol.mock.calls.length]).toEqual([0, 0]);

for (const [name, send] of Object.entries(ways)) {
  const purchase = name === "a purchase";
  describe(`${name} the sponsor was asked to send`, () => {
    for (const [why, answer] of Object.entries(unknown)) {
      it(`${why}, and it landed: the page has its signature and sends nothing more`, async () => {
        routes(answer, [ok({ outcome: "unknown" }), "unreachable", ok({ outcome: "landed", signature: "first-sig" })]);
        expect(await settle(send(signer()))).toEqual({ value: "first-sig" });
        neverPaidTwice();
      });
      it(`${why}, and nobody can say: the Player is told to check first, and nothing more is sent`, async () => {
        routes(answer, ["unreachable"]);
        const { error } = await settle(send(signer()));
        expect(plainError(error)).toBe(UNCONFIRMED);
        expect(await asRefund(error)).toBe("unknown");
        neverPaidTwice();
      });
    }

    it("it failed on chain: the Player sees that, and trying again is theirs to do", async () => {
      routes(chain('{"InstructionError":[2,{"Custom":1}]}'), [ok({ outcome: "failed", signature: "first-sig", error: '{"InstructionError":[2,{"Custom":1}]}' })]);
      const { error } = await settle(send(signer()));
      expect(error).toMatchObject({ sig: "first-sig", txErr: { InstructionError: [2, { Custom: 1 }] } });
      expect(await asRefund(error)).toBe("failed");
      expect(plainError(error)).not.toBe(UNCONFIRMED);
      neverPaidTwice();
    });
    it(purchase ? "it can no longer land: the Player hears that nothing was taken, and buying again is theirs to do" : "it can no longer land: the wallet pays for the way out, once", async () => {
      routes("unreachable", [ok({ outcome: "unknown" }), ok({ outcome: "expired" })]);
      const got = await settle(send(signer()));
      if (!purchase) {
        expect(got).toEqual({ value: "own-sig" });
        return expect(sendBase).toHaveBeenCalledTimes(1);
      }
      expect(plainError(got.error)).toBe("That didn’t go through, so nothing was taken. If you try again, your wallet pays the network fee.");
      expect(await asRefund(got.error)).toBe("failed");
      neverPaidTwice();
    });
    it("however fast the wallet signed, the page waits until the server can say so", async () => {
      for (const signsIn of [0, 1_000, 3_000, 5_000, 9_000]) {
        const tx = dropped();
        routes("unreachable", [tx.outcome], tx.build);
        const got = await settle(send(signer(signsIn)));
        expect(purchase ? plainError(got.error) : got.value, `signed in ${signsIn} ms`).toMatch(purchase ? /nothing was taken/i : "own-sig");
      }
    });
    it("an app server from before this answer existed: the Player is told to check first", async () => {
      routes(chain("not confirmed in time"));
      expect(plainError((await settle(send(signer()))).error)).toBe(UNCONFIRMED);
      neverPaidTwice();
    });

    for (const [why, body, status] of [
      ["over a limit", { code: "account-limit", error: "limit", sent: false }, 429],
      ["empty", { code: "sponsor-empty", error: "empty", sent: false }, 503],
      ["refused by the network before it took the transaction", { code: "chain", error: "Transaction failed: custom program error: 0x1", sent: false }, 502],
    ] as const) {
      it(`${why}, so it was never sent: the Player's own SOL pays, once`, async () => {
        const calls = routes({ status, body });
        expect(await settle(send(signer()))).toEqual({ value: "own-sig" });
        expect(sendBase).toHaveBeenCalledTimes(1);
        expect(calls).not.toContain("/api/sponsor/outcome");
      });
    }
  });
}

describe("a new Account the sponsor was asked to create", () => {
  const create = async () => (await import("./match-flow")).createAccountSponsored(signer(), noToken);
  it("landed, though the answer was lost: it is there, and the Player is not asked for SOL", async () => {
    routes("unreachable", [ok({ outcome: "landed", signature: "first-sig" })]);
    expect(await settle(create())).toEqual({ value: true });
  });
  it("nobody can say: the Player is told to check, not sent on to pay for a second one", async () => {
    routes(unknown["the host cut the request off"], ["unreachable"]);
    expect(plainError((await settle(create())).error)).toBe(UNCONFIRMED);
  });
  it("can no longer land: carries on the usual way", async () => {
    routes("unreachable", [ok({ outcome: "expired" })]);
    expect(await settle(create())).toEqual({ value: false });
  });
  it("refused before it was sent: carries on the usual way", async () => {
    routes({ status: 429, body: { code: "global-limit", error: "paused", sent: false } });
    expect(await settle(create())).toEqual({ value: false });
  });
});

describe("a Match cancelled by its seat key", () => {
  it("whose copy can no longer land is cancelled by the wallet itself, without asking the sponsor a second time", async () => {
    seatOf.key = signer();
    const calls = routes("unreachable", [ok({ outcome: "expired" })]);
    expect(await settle(ways["a cancelled Match"](signer()))).toEqual({ value: "own-sig" });
    expect(calls.filter((c) => c === "/api/sponsor/submit")).toHaveLength(1);
    expect(sendBase).toHaveBeenCalledTimes(1);
  });
});
