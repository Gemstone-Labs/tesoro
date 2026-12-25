import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENTRIES_CLOSED, ENTRIES_UNCONFIRMED } from "./entries-closed";

/**
 * The entries switch on the page's real send path: `sendEntryTx` with the real sponsor client. Only the network is
 * replaced (`fetch`, answering as the app's `/api/sponsor` routes do), with the chain sender and the wallet's SOL check.
 */
const { sendBase, sendSignedRaw, funding } = vi.hoisted(() => ({ sendBase: vi.fn(), sendSignedRaw: vi.fn(), funding: { wait: async () => {} } }));
vi.mock("./client", () => ({ getChain: () => ({ base: {}, sendBase, sendSignedRaw }) }));
vi.mock("./demo-client", () => ({ ensureSol: async () => funding.wait() }));

const relayer = Keypair.generate().publicKey;
const wallet = Keypair.generate().publicKey;
const signer = { publicKey: wallet, signSerialized: async (b: Uint8Array) => b, signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) } as never;
const noToken = async () => null;

type Answer = { status: number; body?: unknown; /** How long the route takes to answer, on the test's clock. */ takesMs?: number } | "unreachable";
/** The wait for SOL after the funding request (`ensureSol` polls for up to 15 s), on the test's clock. */
const FUNDING_WAIT_MS = 15_000;
const passes = (ms: number) => vi.setSystemTime(Date.now() + ms);
const ENTRIES = "/api/sponsor/entries";
const open = { status: 200, body: { closed: false } };
const closedNow = { status: 200, body: { closed: true } };
const paying = { status: 200, body: { relayer: relayer.toBase58(), paused: false, low: false } };
const paused = { status: 200, body: { ...paying.body, paused: true } };
const refusal = (code: string, status = 503) => ({ status, body: { code, error: code } });
const builtMessage = () => {
  const message = new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message();
  return { message: Buffer.from(message.serialize()).toString("base64"), meta: "{}", mac: "mac" };
};

/** The app's routes: each path answers from its list in order, the last answer repeating. `calls` is every request made. */
function routes(answers: Record<string, Answer[]>) {
  const calls: string[] = [];
  const left = Object.fromEntries(Object.entries(answers).map(([path, list]) => [path, [...list]]));
  vi.stubGlobal("fetch", async (url: string) => {
    // These Players confirmed they are 18 or older (entry-age.test.ts covers the ones who did not).
    if (url === "/api/age") return new Response(JSON.stringify({ confirmed: true }), { status: 200 });
    calls.push(url);
    const list = left[url];
    if (!list) throw new Error(`no route ${url}`);
    const answer = list.length > 1 ? list.shift()! : list[0];
    if (answer === "unreachable") throw new TypeError("Failed to fetch");
    if (answer.takesMs) passes(answer.takesMs);
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

describe("the entries switch on the page's send path", () => {
  let entry: typeof import("./entry");
  let built: boolean[];
  const build = async (_payer: PublicKey, sponsored: boolean) => (built.push(sponsored), []);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    entry = await import("./entry");
    entry.resetRelayerCacheForTest();
    built = [];
    sendBase.mockReset().mockResolvedValue("self-sig");
    sendSignedRaw.mockReset().mockResolvedValue("assigned-sig");
    funding.wait = async () => {};
  });
  afterEach(() => (vi.unstubAllGlobals(), vi.useRealTimers()));

  for (const [name, answer] of [["cannot be reached", "unreachable"], ["answers with an error", { status: 500 }], ["answers without saying whether entries are open", { status: 200, body: {} }]] as [string, Answer][]) {
    it(`sends nothing when the app's server ${name}: not sponsored, not from the Player's own SOL, and says why`, async () => {
      const calls = routes({ [ENTRIES]: [answer], "/api/sponsor": [paying] });
      await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_UNCONFIRMED);
      await expect(entry.sendEntryTx(signer, noToken, build, { sponsorable: false })).rejects.toThrow(ENTRIES_UNCONFIRMED);
      await expect(entry.sendEntryTx(signer, noToken, build, { assign: true })).rejects.toThrow(ENTRIES_UNCONFIRMED);
      expect(built).toEqual([]);
      expect(sendBase).not.toHaveBeenCalled();
      expect(sendSignedRaw).not.toHaveBeenCalled();
      expect(calls).toEqual([ENTRIES, ENTRIES, ENTRIES]);
    });
  }

  it("asks again on the next try: an outage is not remembered", async () => {
    const calls = routes({ [ENTRIES]: ["unreachable", open], "/api/sponsor": [paying], "/api/sponsor/build": [{ status: 200, body: builtMessage() }], "/api/sponsor/submit": [{ status: 200, body: { signature: "sponsored-sig" } }] });
    await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_UNCONFIRMED);
    expect(await entry.sendEntryTx(signer, noToken, build)).toEqual({ sig: "sponsored-sig", sponsored: true, table: false });
    expect(calls).toEqual([ENTRIES, ENTRIES, "/api/sponsor", "/api/sponsor/build", "/api/sponsor/submit"]);
  });

  it("the Player still pays for an entry when the sponsor is paused, and when the sponsor itself cannot answer: entries were confirmed open", async () => {
    routes({ [ENTRIES]: [open], "/api/sponsor": [paused] });
    expect(await entry.sendEntryTx(signer, noToken, build)).toEqual({ sig: "self-sig", sponsored: false, table: false });
    entry.resetRelayerCacheForTest();
    routes({ [ENTRIES]: [open], "/api/sponsor": [{ status: 500 }] });
    expect(await entry.sendEntryTx(signer, noToken, build)).toEqual({ sig: "self-sig", sponsored: false, table: false });
    expect(built).toEqual([false, false]);
  });

  it("a page that read 'open' a while ago confirms again before the Player pays, and sends nothing when it no longer can", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const calls = routes({ [ENTRIES]: [open, "unreachable"], "/api/sponsor": [paying], "/api/sponsor/build": [refusal("sponsor-paused")] });
      // the first entry reads the status and is refused by a paused sponsor: the status is seconds old, the Player pays
      expect((await entry.sendEntryTx(signer, noToken, build)).sponsored).toBe(false);
      expect(sendBase).toHaveBeenCalledTimes(1);
      // half a minute later the page still holds that 'open' and the app's server is down
      vi.setSystemTime(1_030_000);
      await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_UNCONFIRMED);
      expect(sendBase).toHaveBeenCalledTimes(1);
      expect(calls.filter((c) => c === ENTRIES).length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("entries closed since the page last looked: the fresh read before the Player pays finds it and nothing is sent", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      routes({ [ENTRIES]: [open, closedNow], "/api/sponsor": [paying], "/api/sponsor/build": [refusal("sponsor-paused")] });
      await entry.sendEntryTx(signer, noToken, build);
      vi.setSystemTime(1_030_000);
      await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_CLOSED);
      expect(sendBase).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the assignment route refuses a self-paid join because entries closed: the join is not sent alone instead", async () => {
    const calls = routes({ [ENTRIES]: [open], "/api/sponsor": [paused], "/api/sponsor/assign": [refusal("entries-closed")] });
    await expect(entry.sendEntryTx(signer, noToken, build, { assign: true })).rejects.toThrow(ENTRIES_CLOSED);
    expect(calls).toContain("/api/sponsor/assign");
    expect(sendBase).not.toHaveBeenCalled();
    expect(sendSignedRaw).not.toHaveBeenCalled();
  });

  it("the assignment route has no table: the self-paid join still travels alone, as before", async () => {
    routes({ [ENTRIES]: [open], "/api/sponsor": [paused], "/api/sponsor/assign": [refusal("no-table", 409)] });
    expect(await entry.sendEntryTx(signer, noToken, build, { assign: true })).toEqual({ sig: "self-sig", sponsored: false, table: true });
  });

  it("a sponsored entry built while open and refused at submit because entries closed is not sent from the Player's SOL, and the next try asks again", async () => {
    const calls = routes({ [ENTRIES]: [open, closedNow], "/api/sponsor": [paying], "/api/sponsor/build": [{ status: 200, body: builtMessage() }], "/api/sponsor/submit": [{ status: 503, body: { code: "entries-closed", error: "entries-closed", sent: false } }] });
    await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_CLOSED);
    expect(sendBase).not.toHaveBeenCalled();
    await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_CLOSED);
    expect(calls).toEqual([ENTRIES, "/api/sponsor", "/api/sponsor/build", "/api/sponsor/submit", ENTRIES]);
  });

  const assigned = { status: 200, body: { tx: Buffer.from([1, 2, 3]).toString("base64"), meta: "{}", mac: "mac" } };

  it("entries close while the Player's wallet waits for SOL: the page asks again right before it sends, and the lone open is not sent", async () => {
    const answers = { [ENTRIES]: [open] as Answer[], "/api/sponsor": [paused] };
    const calls = routes(answers);
    // the funding wait: maintenance starts during it
    let later: string[] = [];
    funding.wait = async () => void (passes(FUNDING_WAIT_MS), (later = routes({ ...answers, [ENTRIES]: [closedNow] })));
    await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_CLOSED);
    expect(sendBase).not.toHaveBeenCalled();
    expect([calls, later]).toEqual([[ENTRIES, "/api/sponsor"], [ENTRIES]]);
  });

  it("the same wait before an assigned join: the server builds it, the page asks again inside the send, and nothing reaches the chain", async () => {
    const answers = { [ENTRIES]: [open] as Answer[], "/api/sponsor": [paused], "/api/sponsor/assign": [assigned] };
    routes(answers);
    let later: string[] = [];
    funding.wait = async () => void (passes(FUNDING_WAIT_MS), (later = routes({ ...answers, [ENTRIES]: [closedNow] })));
    await expect(entry.sendEntryTx(signer, noToken, build, { assign: true })).rejects.toThrow(ENTRIES_CLOSED);
    expect(later).toEqual(["/api/sponsor/assign", ENTRIES]);
    expect(sendSignedRaw).not.toHaveBeenCalled();
    expect(sendBase).not.toHaveBeenCalled();
  });

  it("entries close while the assignment route is slow and then has no table: the join is not sent alone", async () => {
    const calls = routes({ [ENTRIES]: [open, closedNow] as Answer[], "/api/sponsor": [paused], "/api/sponsor/assign": [{ ...refusal("no-table", 409), takesMs: 8_000 }] });
    await expect(entry.sendEntryTx(signer, noToken, build, { assign: true })).rejects.toThrow(ENTRIES_CLOSED);
    expect(calls.at(-1)).toBe(ENTRIES);
    expect(sendBase).not.toHaveBeenCalled();
  });

  it("the server stops answering during the wait: nothing is sent, and the Player is told it could not be confirmed", async () => {
    const answers = { [ENTRIES]: [open] as Answer[], "/api/sponsor": [paused] };
    routes(answers);
    funding.wait = async () => void (passes(FUNDING_WAIT_MS), routes({ ...answers, [ENTRIES]: ["unreachable"] }));
    await expect(entry.sendEntryTx(signer, noToken, build)).rejects.toThrow(ENTRIES_UNCONFIRMED);
    expect(sendBase).not.toHaveBeenCalled();
  });

  it("a self-paid entry with no wait asks once, and goes out on that answer", async () => {
    const calls = routes({ [ENTRIES]: [open], "/api/sponsor": [paused] });
    await expect(entry.sendEntryTx(signer, noToken, build)).resolves.toMatchObject({ sig: "self-sig", sponsored: false });
    expect(calls.filter((c) => c === ENTRIES)).toHaveLength(1);
  });

  it("an exit's way to the relayer never asks about the switch: its key while it pays, null when it cannot be reached, never an error", async () => {
    let calls = routes({ "/api/sponsor": ["unreachable"] });
    expect(await entry.relayerKey()).toBeNull();
    entry.resetRelayerCacheForTest();
    calls = routes({ "/api/sponsor": [paying] });
    expect((await entry.relayerKey())?.toBase58()).toBe(relayer.toBase58());
    expect(calls).toEqual(["/api/sponsor"]);
  });
});
