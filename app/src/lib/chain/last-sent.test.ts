import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TxUnconfirmedError } from "@/games/block-puzzle/tx";

/**
 * A Player who presses Buy or Cash out again before the first one is settled (closed the sheet, reloaded, has another tab) does
 * not pay twice. The real send path runs against a model of the app's server and the chain; each `tab()` is a page of its own
 * that shares the browser's storage, so a reload is a new tab whose old one is never heard from again.
 */
const { sendBase, base } = vi.hoisted(() => ({ sendBase: vi.fn(), base: { getEpochInfo: vi.fn(), getSignatureStatuses: vi.fn() } }));
const relayer = Keypair.generate();
const moves = (player: PublicKey) => [new TransactionInstruction({ programId: PublicKey.default, keys: [{ pubkey: player, isSigner: true, isWritable: true }], data: Buffer.alloc(0) })];
vi.mock("./client", () => ({ getChain: () => ({ base, sendBase }) }));
vi.mock("./demo-client", () => ({ ensureSol: async () => undefined }));
vi.mock("./core/ix", async (orig) => ({ ...(await orig<typeof import("./core/ix")>()), buyGemasIxs: (_c: unknown, a: { wallet: PublicKey }) => moves(a.wallet), cashOutIxs: (_c: unknown, a: { wallet: PublicKey }) => moves(a.wallet) }));

const MIN = 60_000;
/** The server and the chain. `lands`: how long after its submit a transaction is on chain, or null for never. */
const net = { answers: true, lands: 1_000 as number | null, outcome: "works" as "works" | "down" | "not-ours", refuse: false, builds: 0 };
let submits: { message: string; at: number }[] = [];
const messageOf = (tx: string) => Buffer.from(VersionedTransaction.deserialize(Buffer.from(tx, "base64")).message.serialize()).toString("base64");
async function serve(url: string, init?: { body: string }) {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const b = JSON.parse(init?.body ?? "{}") as { address: string; tx: string };
  switch (url) {
    case "/api/sponsor":
      return reply(200, { relayer: relayer.publicKey.toBase58(), paused: false, low: false });
    case "/api/sponsor/purchases":
      return reply(200, { closed: false });
    case "/api/age":
      return reply(200, { confirmed: true });
    case "/api/sponsor/build": {
      const recentBlockhash = new PublicKey(Buffer.alloc(32, ++net.builds)).toBase58();
      const message = new TransactionMessage({ payerKey: relayer.publicKey, recentBlockhash, instructions: moves(new PublicKey(b.address)) }).compileToV0Message();
      return reply(200, { message: Buffer.from(message.serialize()).toString("base64"), meta: "{}", mac: "mac" });
    }
    case "/api/sponsor/submit":
      if (net.refuse) return reply(503, { code: "sponsor-empty", error: "empty", sent: false });
      submits.push({ message: messageOf(b.tx), at: Date.now() });
      if (!net.answers) throw new TypeError("Failed to fetch");
      return reply(200, { signature: `sig-${submits.length}` });
    case "/api/sponsor/outcome": {
      if (net.outcome === "down") return reply(500, { code: "error", error: "down" });
      if (net.outcome === "not-ours") return reply(400, { code: "not-ours", error: "not ours" });
      const n = submits.findIndex((s) => s.message === messageOf(b.tx));
      const age = Date.now() - (submits[n]?.at ?? 0);
      if (n >= 0 && net.lands !== null && age >= net.lands) return reply(200, { outcome: "landed", signature: `sig-${n + 1}` });
      return reply(200, { outcome: age > 80_000 ? "expired" : "unknown" });
    }
  }
  return reply(404, {});
}

const player = (o: { signsIn?: number } = {}) => {
  const key = Keypair.generate();
  const sign = async (raw: Uint8Array) => {
    await new Promise((r) => setTimeout(r, o.signsIn ?? 0));
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign([key]);
    return tx.serialize();
  };
  return { publicKey: key.publicKey, signSerialized: sign, signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) };
};
type Player = ReturnType<typeof player>;
const plan = { problem: null, quote: { amount: 20_000_000n, received: 20_000_000n }, amount: 20_000_000n, minReceived: 1n, freeUsdc: 0n, payWith: "usdc", maxFeeBps: 1_500 } as never;
/** A page of the app: its own copy of every module, the browser's shared storage. Like a sheet, it says which warning it has shown. */
async function tab() {
  vi.resetModules();
  const { buyGemas, cashOut } = await import("../wallet/send");
  const { plainError } = await import("../errors");
  let warned: string | undefined;
  const run = (p: Promise<string>) => p.then((sig) => ({ sig }), (e: { note?: string }) => ((warned = e.note ?? warned), { says: plainError(e) })) as Promise<{ sig?: string; says?: string }>;
  return {
    purchase: (who: Player) => run(buyGemas(who as never, async () => null, { config: null, tournament: null, account: {} } as never, plan, undefined, warned)),
    "cash-out": (who: Player) => run(cashOut(who as never, async () => null, {} as never, plan, warned)),
  };
}
/** The browser's storage; `blocked` throws on every use, as a page with site data turned off does. `shows`: ms until a write is seen. */
function storage(blocked = false, shows = 0) {
  const kept = new Map<string, string>();
  const touch = <T,>(f: () => T) => {
    if (blocked) throw new DOMException("denied", "SecurityError");
    return f();
  };
  vi.stubGlobal("localStorage", { getItem: (k: string) => touch(() => kept.get(k) ?? null), setItem: (k: string, v: string) => touch(() => void (shows ? setTimeout(() => kept.set(k, v), shows) : kept.set(k, v))), removeItem: (k: string) => touch(() => void kept.delete(k)) });
  return kept;
}
/** The page is gone (reloaded, or its tab closed): whatever it was waiting for never comes. */
const leave = () => vi.clearAllTimers();
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function done<T>(p: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return p;
}

let kept: Map<string, string>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", serve);
  kept = storage();
  submits = [];
  Object.assign(net, { answers: true, lands: 1_000, outcome: "works", refuse: false });
  sendBase.mockReset().mockResolvedValue("own-sig");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

for (const move of ["purchase", "cash-out"] as const) {
  describe(`a second ${move}`, () => {
    const wentThrough = { says: `Your last ${move} went through, so this one was not sent.` };
    const stillGoing = { says: `Your last ${move} is still going through. Wait a minute, then try again.` };

    it("after the first is confirmed is a second one: it goes out at once", async () => {
      const [ana, page] = [player(), await tab()];
      expect(await done(page[move](ana))).toEqual({ sig: "sig-1" });
      expect(await done(page[move](ana))).toEqual({ sig: "sig-2" });
      expect(await done((await tab())[move](ana))).toEqual({ sig: "sig-3" });
    });

    for (const [how, reopened] of [["closing the sheet", false], ["a reload", true]] as const) {
      it(`after ${how} waits for the first, says it went through and sends nothing; the next press is a new one`, async () => {
        const ana = player();
        let page = await tab();
        Object.assign(net, { answers: false, lands: 40_000 });
        void page[move](ana);
        await pass(10_000);
        if (reopened) {
          leave();
          page = await tab();
        }
        expect(await done(page[move](ana))).toEqual(wentThrough);
        expect(submits).toHaveLength(1);
        net.answers = true;
        expect(await done(page[move](ana))).toEqual({ sig: "sig-2" });
      });
    }

    it("goes ahead once the first is known never to land, and the wallet pays for it", async () => {
      const ana = player();
      Object.assign(net, { answers: false, lands: null });
      void (await tab())[move](ana);
      await pass(10_000);
      leave();
      net.answers = true;
      const again = (await tab())[move](ana);
      await pass(60_000);
      expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 0]);
      expect(await done(again)).toEqual({ sig: "own-sig" });
      expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 1]);
      expect(await done((await tab())[move](ana))).toEqual({ sig: "sig-2" });
    });

    for (const shows of [0, 5]) {
      it(`in another tab at the same moment is not sent, when tabs see each other's writes after ${shows} ms`, async () => {
        storage(false, shows);
        const [ana, one, two] = [player(), await tab(), await tab()];
        Object.assign(net, { answers: false, lands: 40_000 });
        const got = await done(Promise.all([one[move](ana), two[move](ana)]));
        expect(submits).toHaveLength(1);
        expect(got).toContainEqual({ sig: "sig-1" });
        expect(got).toContainEqual(stillGoing);
      });
    }

    it("is not sent when another tab's goes out just as this one starts", async () => {
      // After this one looked for a last one, and after it noted what it found. Any later, both tabs look again.
      for (const reads of [1, 2]) {
        kept = storage();
        const [ana, page] = [player(), await tab()];
        const theirs = JSON.stringify({ id: "theirs", at: Date.now(), state: "sent", amount: "1", tx: { tx: "", meta: "", mac: "" } });
        const { getItem } = localStorage;
        let n = 0;
        localStorage.getItem = (k) => {
          const seen = getItem(k);
          if (++n === reads) kept.set(k, theirs);
          return seen;
        };
        net.outcome = "down";
        expect(await done(page[move](ana)), `after read ${reads}`).toEqual(stillGoing);
        expect(submits).toHaveLength(0);
      }
    });

    it("that was still being signed when the first landed is not sent either", async () => {
      const ana = player();
      const slow = { ...ana, signSerialized: async (raw: Uint8Array) => (await new Promise((r) => setTimeout(r, 30_000)), ana.signSerialized(raw)) };
      const [one, two] = [await tab(), await tab()];
      const late = two[move](slow);
      await pass(1_000);
      expect(await Promise.all([one[move](ana), pass(5_000)])).toEqual([{ sig: "sig-1" }, expect.anything()]);
      expect(await done(late)).toEqual(wentThrough);
      expect(submits).toHaveLength(1);
    });

    it("by another wallet on the same phone is not held up, and leaves the first wallet's alone", async () => {
      const [ana, ben, page] = [player(), player(), await tab()];
      Object.assign(net, { answers: false, lands: 40_000 });
      void page[move](ana);
      await pass(5_000);
      net.answers = true;
      expect(await Promise.all([page[move](ben), pass(1_000)])).toEqual([{ sig: "sig-2" }, expect.anything()]);
      expect(await done((await tab())[move](ana))).toEqual(wentThrough);
      expect(submits).toHaveLength(2);
    });

    it.each(["refuses every use of its storage", "refuses even to name it"])("is still held back in the same page when the browser %s, and a first one works as ever", async (how) => {
      storage(true);
      if (how.endsWith("name it")) Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new DOMException("The operation is insecure.", "SecurityError"); } });
      const [ana, page] = [player(), await tab()];
      Object.assign(net, { answers: false, lands: 40_000 });
      void page[move](ana);
      await pass(10_000);
      expect(await done(page[move](ana))).toEqual(wentThrough);
      expect(submits).toHaveLength(1);
    });

    for (const outcome of ["down", "not-ours"] as const) {
      it(`is not held back for ever by a first one nobody can settle (${outcome}): the Player is told to check, and the wallet pays only when they press again`, async () => {
        const ana = player();
        Object.assign(net, { answers: false, outcome });
        void (await tab())[move](ana);
        await pass(MIN);
        const page = await tab();
        expect(await done(page[move](ana))).toEqual(stillGoing);
        vi.setSystemTime(Date.now() + 5 * MIN);
        // It may have landed, so this press sends nothing at all.
        const check = { says: `We can’t tell whether your last ${move} went through. Check your ${move === "purchase" ? "Gemas" : "USDC"} first. If you try again, your wallet pays the network fee.` };
        expect(await done(page[move](ana))).toEqual(check);
        // Nor does one in a tab that has not said so itself, however long after.
        for (const later of [0, 11 * MIN]) {
          vi.setSystemTime(Date.now() + later);
          expect(await done((await tab())[move](ana))).toEqual(check);
        }
        expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 0]);
        expect(await done(page[move](ana))).toEqual({ sig: "own-sig" });
        expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 1]);
        net.answers = true;
        expect(await done(page[move](ana))).toEqual({ sig: "sig-2" });
      });
    }

    it("is not held back by a record that makes no sense", async () => {
      const [ana, page] = [player(), await tab()];
      await done(page[move](ana));
      const [name] = [...kept.keys()];
      for (const junk of ["", "null", "[]", "{", '{"state":"sent"}', '{"id":"x","at":1,"state":"sent","amount":"1","tx":{"sig":1}}', '{"id":"x","at":1,"state":"sent","amount":"many","tx":{"sig":"s"}}']) {
        kept.set(name, junk);
        expect(await done(page[move](ana)), junk).toMatchObject({ sig: expect.any(String) });
      }
    });

    it("paid by the wallet itself is remembered the same way, also when the send only seemed to fail", async () => {
      const ana = player();
      net.refuse = true;
      base.getEpochInfo.mockResolvedValue({ absoluteSlot: 10, blockHeight: 100 });
      base.getSignatureStatuses.mockResolvedValue({ context: { slot: 10 }, value: [null] });
      for (const error of [new TxUnconfirmedError("own-1", 100), new TypeError("Failed to fetch")]) {
        sendBase.mockReset().mockImplementationOnce(async (_s: unknown, _i: unknown, signed: (sig: string, lastValid: number) => Promise<void>) => (await signed("own-1", 100), Promise.reject(error)));
        await done((await tab())[move](ana));
        const page = await tab();
        base.getSignatureStatuses.mockResolvedValue({ context: { slot: 10 }, value: [null] });
        expect(await done(page[move](ana))).toEqual(stillGoing);
        base.getSignatureStatuses.mockResolvedValue({ context: { slot: 10 }, value: [{ confirmationStatus: "confirmed", err: null }] });
        expect(await done(page[move](ana))).toEqual(wentThrough);
        expect(sendBase).toHaveBeenCalledTimes(1);
      }
    });

    it("cannot be made from what the browser keeps: the Player's signature is not in it", async () => {
      const ana = player();
      Object.assign(net, { answers: false, lands: 40_000 });
      void (await tab())[move](ana);
      await pass(5_000);
      const [record] = [...kept.values()].map((v) => JSON.parse(v) as { tx: { tx: string; meta: string; mac: string } });
      expect(Object.keys(record.tx).sort()).toEqual(["mac", "meta", "tx"]);
      const tx = VersionedTransaction.deserialize(Buffer.from(record.tx.tx, "base64"));
      expect(VersionedMessage.deserialize(tx.message.serialize()).header.numRequiredSignatures).toBe(2);
      expect(tx.signatures.every((s) => s.every((byte) => byte === 0))).toBe(true);
    });
  });
}

describe("a server that cannot send, while everything else works", () => {
  beforeEach(() => Object.assign(net, { answers: false, lands: null }));
  const nothing = "That didn’t go through, so nothing was taken. If you try again, your wallet pays the network fee.";

  it("a cash-out: the wallet pays in the same press", async () => {
    const [ana, page] = [player(), await tab()];
    expect(await done(page["cash-out"](ana))).toEqual({ sig: "own-sig" });
    expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 1]);
  });
  it("a purchase: the Player hears that nothing was taken, and the wallet pays on their next press, once", async () => {
    const [ana, page] = [player(), await tab()];
    expect(await done(page.purchase(ana))).toEqual({ says: nothing });
    expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 0]);
    expect(await done((await tab()).purchase(ana))).toEqual({ sig: "own-sig" });
    expect([submits.length, sendBase.mock.calls.length]).toEqual([1, 1]);
    net.answers = true;
    expect(await done(page.purchase(ana))).toEqual({ sig: "sig-2" });
  });
  it("a purchase: when the wallet did not pay either, or long after, the sponsor is asked again", async () => {
    const [ana, page] = [player(), await tab()];
    await done(page.purchase(ana));
    sendBase.mockRejectedValueOnce(new Error("Not enough SOL"));
    expect(await done(page.purchase(ana))).toEqual({ says: "Not enough SOL" });
    expect(await done(page.purchase(ana))).toEqual({ says: nothing });
    vi.setSystemTime(Date.now() + 11 * MIN);
    net.answers = true;
    expect(await done(page.purchase(ana))).toEqual({ sig: "sig-3" });
  });
});
