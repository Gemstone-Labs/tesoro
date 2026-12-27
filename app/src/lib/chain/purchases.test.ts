import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PURCHASES_CLOSED, PURCHASES_UNCONFIRMED, PurchasesClosedError } from "./purchases-closed";

/**
 * The purchases switch on the page's real send path: `buyGemas` and `cashOut` with the real sponsor client and the real record of
 * the last purchase. Only the network is replaced (`fetch`, answering as the app's routes do), with the chain sender.
 */
const { sendBase, network } = vi.hoisted(() => ({ sendBase: vi.fn(), network: vi.fn() }));
const ix = () => ({ programId: PublicKey.default, keys: [], data: Buffer.alloc(0) });
vi.mock("./client", () => ({ getChain: () => ({ base: {}, sendBase }) }));
vi.mock("./demo-client", () => ({ ensureSol: async () => undefined }));
vi.mock("./core/ix", async (orig) => ({ ...(await orig<typeof import("./core/ix")>()), buyGemasIxs: () => [ix()], cashOutIxs: () => [ix()], createAccountIx: () => ix() }));

const { buyGemas, cashOut } = await import("../wallet/send");
const { isUnsettled } = await import("./last-sent");
const { PURCHASES_ROUTE, onPurchases, purchasesPaused, readPurchases, resetPurchasesForTest } = await import("./purchases");

type Reply = { status: number; body?: unknown } | "unreachable";
const ok = (body: unknown): Reply => ({ status: 200, body });
const [open, closed] = [ok({ closed: false }), ok({ closed: true })];
const relayer = Keypair.generate().publicKey;
const status = (paused: boolean) => ok({ relayer: relayer.toBase58(), paused, low: false });
const built = ok({ message: Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64"), meta: "{}", mac: "mac" });
const refused: Reply = { status: 503, body: { code: "purchases-closed", error: PURCHASES_CLOSED, sent: false } };
const [BUILD, SUBMIT, OUTCOME] = ["/api/sponsor/build", "/api/sponsor/submit", "/api/sponsor/outcome"];

/** Each path answers from its list in order, the last answer repeating. `calls` is every request made. */
function routes(answers: Record<string, Reply[]>) {
  const calls: string[] = [];
  const left: Record<string, Reply[]> = Object.fromEntries(Object.entries({ "/api/age": [ok({ confirmed: true })], "/api/sponsor": [status(false)], [BUILD]: [built], [SUBMIT]: [ok({ signature: "sponsored-sig" })], ...answers }).map(([path, list]) => [path, [...list]]));
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const list = left[url];
    if (!list) throw new Error(`no route ${url}`);
    const answer = list.length > 1 ? list.shift()! : list[0];
    if (answer === "unreachable") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
  });
  return calls;
}

const noToken = async () => null;
const plan = (freeUsdc = 0n) => ({ problem: null, quote: { amount: 10_000_000n, received: 10_000_000n }, amount: 10_000_000n, minReceived: 1n, freeUsdc, payWith: "usdc", maxFeeBps: 1_500 }) as never;
const player = () => ({ publicKey: Keypair.generate().publicKey, signSerialized: async (b: Uint8Array) => b, signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) });
const buy = (who: ReturnType<typeof player>, freeUsdc = 0n) => buyGemas(who as never, noToken, { config: null, tournament: null, account: {} } as never, plan(freeUsdc));
const caught = (p: Promise<unknown>) => p.then((value) => ({ value }), (error: unknown) => ({ error })) as Promise<{ value?: unknown; error?: unknown }>;

beforeEach(() => {
  resetPurchasesForTest();
  network.mockReset();
  // The wallet signs, the page has its last word, and only then does the transaction leave.
  sendBase.mockReset().mockImplementation(async (_signer: unknown, _ixs: unknown, before?: (sig: string, lastValid: number) => Promise<void>) => {
    await before?.("own-sig", 1);
    network();
    return "own-sig";
  });
});
afterEach(() => (vi.unstubAllGlobals(), vi.useRealTimers()));

describe("a purchase while buying is stopped", () => {
  it("is not prepared: nothing is built, signed or sent, no free test USDC is asked for, and the Player reads why", async () => {
    const calls = routes({ [PURCHASES_ROUTE]: [closed] });
    const { error } = await caught(buy(player(), 5n));
    expect(error).toBeInstanceOf(PurchasesClosedError);
    expect((error as Error).message).toBe(PURCHASES_CLOSED);
    expect(calls).toEqual([PURCHASES_ROUTE]);
    expect(sendBase).not.toHaveBeenCalled();
  });

  for (const [name, answer] of [["cannot be reached", "unreachable"], ["answers with an error", { status: 500 }], ["answers without saying", ok({})]] as [string, Reply][]) {
    it(`is not sent either when the app's server ${name}: it may be stopped`, async () => {
      const calls = routes({ [PURCHASES_ROUTE]: [answer] });
      expect((await caught(buy(player()))).error).toEqual(new Error(PURCHASES_UNCONFIRMED));
      expect(calls).toEqual([PURCHASES_ROUTE]);
    });
  }

  it("a page that asked while it was open: the server refuses to build, and the wallet does not pay instead", async () => {
    routes({ [PURCHASES_ROUTE]: [open], [BUILD]: [refused] });
    expect((await caught(buy(player()))).error).toBeInstanceOf(PurchasesClosedError);
    expect(sendBase).not.toHaveBeenCalled();
    expect(purchasesPaused()).toBe(true);
  });

  it("signed before it stopped and refused at the send: the wallet does not pay instead, and nothing is left to wait for", async () => {
    const ana = player();
    const calls = routes({ [PURCHASES_ROUTE]: [open], [SUBMIT]: [refused] });
    expect((await caught(buy(ana))).error).toBeInstanceOf(PurchasesClosedError);
    expect(sendBase).not.toHaveBeenCalled();
    expect(calls).not.toContain(OUTCOME);
    expect(isUnsettled("purchase", ana.publicKey.toBase58())).toBe(false);
  });

  for (const [name, second, says] of [["it stopped", closed, PURCHASES_CLOSED], ["nobody can say whether it did", "unreachable", PURCHASES_UNCONFIRMED]] as [string, Reply, string][]) {
    it(`one the wallet pays for: ${name} while the Player was signing, so it does not leave the page`, async () => {
      const ana = player();
      routes({ [PURCHASES_ROUTE]: [open, second], "/api/sponsor": [status(true)] });
      expect(((await caught(buy(ana))).error as Error).message).toBe(says);
      expect(sendBase).toHaveBeenCalledTimes(1);
      expect(network).not.toHaveBeenCalled();
      expect(isUnsettled("purchase", ana.publicKey.toBase58())).toBe(false);
    });
  }

  it("sent before it stopped, and the answer was lost: the page learns that it went through", async () => {
    vi.useFakeTimers();
    routes({ [PURCHASES_ROUTE]: [open, closed], [SUBMIT]: ["unreachable"], [OUTCOME]: [ok({ outcome: "unknown" }), ok({ outcome: "landed", signature: "first-sig" })] });
    const got = caught(buy(player()));
    await vi.runAllTimersAsync();
    expect(await got).toEqual({ value: "first-sig" });
    expect(sendBase).not.toHaveBeenCalled();
  });

  it("cash-outs never ask: sponsored, and paid by the wallet", async () => {
    const calls = routes({ [PURCHASES_ROUTE]: [closed] });
    expect(await cashOut(player() as never, noToken, {} as never, plan())).toBe("sponsored-sig");
    const empty = routes({ [PURCHASES_ROUTE]: [closed], [BUILD]: [{ status: 503, body: { code: "sponsor-empty", error: "empty" } }] });
    expect(await cashOut(player() as never, noToken, {} as never, plan())).toBe("own-sig");
    expect([...calls, ...empty]).not.toContain(PURCHASES_ROUTE);
  });
});

describe("a purchase while the switch is off", () => {
  it("is sponsored as before, and the wallet still pays when the sponsor will not", async () => {
    routes({ [PURCHASES_ROUTE]: [open] });
    expect(await buy(player())).toBe("sponsored-sig");
    routes({ [PURCHASES_ROUTE]: [open], [BUILD]: [{ status: 429, body: { code: "account-limit", error: "limit" } }] });
    expect(await buy(player())).toBe("own-sig");
    expect(network).toHaveBeenCalledTimes(1);
  });
});

describe("what the screens know of the switch", () => {
  it("nothing until an answer; then each answer, told once; an outage leaves the last one", async () => {
    routes({ [PURCHASES_ROUTE]: ["unreachable", closed, closed, "unreachable", open] });
    const heard = vi.fn();
    const stop = onPurchases(heard);
    const seen: boolean[] = [purchasesPaused()];
    for (let i = 0; i < 5; i++) {
      await readPurchases().catch(() => undefined);
      seen.push(purchasesPaused());
    }
    expect(seen).toEqual([false, false, true, true, true, false]);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });
});
