import { type Connection, Keypair, SendTransactionError, Transaction, TransactionInstruction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import { LOST_LOOK_MS, TeeSender } from "./tee-sender";

const hash = () => Keypair.generate().publicKey.toBase58();
const programId = Keypair.generate().publicKey;
const resolve = new TransactionInstruction({ programId, keys: [], data: Buffer.from([1]) });
const claim = new TransactionInstruction({ programId, keys: [], data: Buffer.from([2]) });

/** Return the hashes in order, repeating the last one. Capture the actual signed wire transactions. */
function rollup(hashes = [hash()], status: () => { err: unknown } | null = () => ({ err: null })) {
  const sender = new TeeSender();
  const player = Keypair.generate();
  const signer = {
    publicKey: player.publicKey,
    async signTransaction<T extends Transaction>(tx: T) {
      tx.partialSign(player);
      return tx;
    },
  };
  const sent: Transaction[] = [];
  let n = 0;
  const conn = {
    getLatestBlockhash: vi.fn(async () => ({ blockhash: hashes[Math.min(n++, hashes.length - 1)] })),
    sendRawTransaction: async (raw: Buffer) => {
      sent.push(Transaction.from(raw));
      return `sig${sent.length}`;
    },
    getSignatureStatuses: vi.fn(async () => ({ value: [status()] })),
    getTransaction: async () => ({ meta: { logMessages: ["one", "two"] } }),
  };
  const send = (ix: TransactionInstruction) => sender.send(conn as unknown as Connection, ix === claim ? "claim_timeout" : "resolve", [ix], signer);
  return { send, sent, conn };
}

describe("TeeSender", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("gets a fresh blockhash for a second resolve", async () => {
    const [a, b] = [hash(), hash()];
    const { send, sent } = rollup([a, b]);
    await send(resolve);
    await send(resolve);
    expect(sent.map(tx => tx.recentBlockhash)).toEqual([a, b]);
  });

  it("sends distinct claim_timeout messages and signatures even when the rollup repeats the hash", async () => {
    const [a, b] = [hash(), hash()];
    const { send, sent } = rollup([a, a, a, b]);
    const start = Date.now();
    await send(claim);
    const second = send(claim);
    await vi.runAllTimersAsync();
    await second;
    expect(Date.now() - start).toBeLessThan(20_000);
    expect(sent.map(tx => tx.recentBlockhash)).toEqual([a, b]);
    expect(sent[0].serializeMessage()).not.toEqual(sent[1].serializeMessage());
    expect(sent[0].signature).not.toEqual(sent[1].signature);
  });

  it("rejects a stuck hash without resending the same transaction", async () => {
    const { send, sent } = rollup();
    await send(claim);
    const rejected = expect(send(claim)).rejects.toThrow(new Error("The rollup kept the same blockhash: try again"));
    await vi.runAllTimersAsync();
    await rejected;
    expect(sent).toHaveLength(1);
  });

  it("shares a cached hash across different actions for 20 seconds", async () => {
    const [a, b] = [hash(), hash()];
    const { send, sent, conn } = rollup([a, b]);
    await send(resolve);
    vi.advanceTimersByTime(19_999);
    await send(claim);
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await send(new TransactionInstruction({ programId, keys: [], data: Buffer.from([3]) }));
    expect(sent.map(tx => tx.recentBlockhash)).toEqual([a, a, b]);
  });

  it("reports the failed status and logs, then refreshes even for a different action", async () => {
    const [a, b] = [hash(), hash()];
    const { send, sent, conn } = rollup([a, b]);
    conn.getSignatureStatuses.mockResolvedValueOnce({ value: [{ err: "AccountNotFound" }] });
    await expect(send(resolve)).rejects.toThrow(new Error('resolve failed sig1: "AccountNotFound"\none\ntwo'));
    await send(claim);
    expect(sent.map(tx => tx.recentBlockhash)).toEqual([a, b]);
  });

  it("checks immediately and confirms on the fourth poll after 750 ms", async () => {
    const start = Date.now();
    const polls: number[] = [];
    const { send } = rollup([hash()], () => {
      polls.push(Date.now() - start);
      return polls.length <= 3 ? null : { err: null };
    });
    const result = send(resolve);
    await vi.runAllTimersAsync();
    expect(await result).toBe("sig1");
    expect(polls).toEqual([0, 250, 500, 750]);
  });

  it("times out after 120 unanswered polls in 30 seconds", async () => {
    const { send, conn } = rollup([hash()], () => null);
    const start = Date.now();
    const rejected = expect(send(resolve)).rejects.toThrow(new Error("resolve not confirmed sig1"));
    await vi.runAllTimersAsync();
    await rejected;
    expect(conn.getSignatureStatuses).toHaveBeenCalledTimes(120);
    expect(Date.now() - start).toBe(30_000);
  });
});

it("unless it is asked to look, a lost reply ends the send at once", async () => {
  const lost = new TypeError("Failed to fetch");
  const key = Keypair.generate();
  const signer = { publicKey: key.publicKey, signTransaction: async <T extends Transaction>(tx: T) => (tx.sign(key), tx) };
  const conn = { getLatestBlockhash: async () => ({ blockhash: hash() }), sendRawTransaction: async () => Promise.reject(lost), getSignatureStatuses: vi.fn() };
  await expect(new TeeSender().send(conn as unknown as Connection, "reveal", [resolve], signer)).rejects.toMatchObject({ name: "Error", message: lost.message, cause: lost });
  expect(conn.getSignatureStatuses).not.toHaveBeenCalled();
});

describe("TeeSender under failure and concurrency", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const player = Keypair.generate();
  const signer = {
    publicKey: player.publicKey,
    async signTransaction<T extends Transaction>(tx: T) {
      tx.partialSign(player);
      return tx;
    },
  };
  const connection = (over: Record<string, unknown>, hashes: string[]) => {
    let n = 0;
    return {
      getLatestBlockhash: vi.fn(async () => ({ blockhash: hashes[Math.min(n++, hashes.length - 1)] })),
      sendRawTransaction: vi.fn(async (raw: Buffer) => `sig-${Transaction.from(raw).signature?.toString("hex").slice(0, 8)}`),
      getSignatureStatuses: vi.fn(async () => ({ value: [{ err: null }] })),
      getTransaction: async () => null,
      ...over,
    };
  };

  it("two concurrent identical steps on a cold cache still send distinct bytes", async () => {
    const [a, b] = [hash(), hash()];
    const conn = connection({}, [a, a, b]);
    const sender = new TeeSender(undefined, () => true);
    const both = Promise.all([0, 1].map(() => sender.send(conn as unknown as Connection, "claim_timeout", [claim], signer)));
    await vi.runAllTimersAsync();
    const sigs = await both;
    expect(new Set(sigs).size).toBe(2);
    const raws = conn.sendRawTransaction.mock.calls.map((c) => (c[0] as Buffer).toString("base64"));
    expect(new Set(raws).size).toBe(2);
  });

  it("re-signs a refused step with a fresh hash, skipping repeated bytes", async () => {
    const [a, b] = [hash(), hash()];
    const conn = connection({}, [a, a, b]);
    conn.sendRawTransaction.mockRejectedValueOnce(new Error("Simulation failed: Blockhash not found"));
    const sender = new TeeSender(undefined, () => true);
    await sender.send(conn as unknown as Connection, "resolve", [resolve], signer);
    const txs = conn.sendRawTransaction.mock.calls.map(([raw]) => Transaction.from(raw));
    expect(txs.map(tx => tx.recentBlockhash)).toEqual([a, b]);
    expect(txs.every(tx => tx.verifySignatures())).toBe(true);
    expect(conn.getSignatureStatuses).toHaveBeenCalledTimes(1);
  });

  it("stops after two blockhash refusals", async () => {
    const conn = connection({}, [hash(), hash(), hash()]);
    const error = Object.assign(new Error("Preflight failed"), { data: { err: "BlockhashNotFound" } });
    conn.sendRawTransaction.mockRejectedValue(error);
    await expect(new TeeSender(undefined, () => true).send(conn as unknown as Connection, "resolve", [resolve], signer)).rejects.toBe(error);
    expect(conn.sendRawTransaction).toHaveBeenCalledTimes(2);
    expect(conn.getSignatureStatuses).not.toHaveBeenCalled();
  });

  it("a refused send does not leave its blockhash cached for the next step", async () => {
    const [a, b] = [hash(), hash()];
    const conn = connection({}, [a, b]);
    const no = new SendTransactionError({ action: "send", signature: "", transactionMessage: "AccountNotFound" });
    conn.sendRawTransaction.mockRejectedValueOnce(no);
    const sender = new TeeSender(undefined, () => true);
    await expect(sender.send(conn as unknown as Connection, "resolve", [resolve], signer)).rejects.toBe(no);
    expect(conn.getSignatureStatuses).not.toHaveBeenCalled();
    expect(conn.sendRawTransaction).toHaveBeenCalledTimes(1);
    await sender.send(conn as unknown as Connection, "claim_timeout", [claim], signer);
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(2);
  });

  it("a move that ran but whose reply was lost is looked up, not called a failure, and its blockhash is not used again", async () => {
    const conn = connection({}, [hash(), hash()]);
    conn.sendRawTransaction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const sender = new TeeSender(undefined, () => true);
    const sig = await sender.send(conn as unknown as Connection, "play", [resolve], signer);
    const [raw] = conn.sendRawTransaction.mock.calls[0];
    expect(sig).toBe(bs58.encode(Transaction.from(raw).signature!));
    expect(conn.getSignatureStatuses).toHaveBeenCalledWith([sig]);
    await sender.send(conn as unknown as Connection, "claim_timeout", [claim], signer);
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(2);
  });

  it("a move whose reply was lost and that never ran ends in that error within ten seconds, also when no look is answered", async () => {
    for (const looks of [async () => ({ value: [null] }), () => new Promise(() => undefined), async () => Promise.reject(new TypeError("Failed to fetch"))]) {
      const conn = connection({ getSignatureStatuses: vi.fn(looks) }, [hash()]);
      const lost = new DOMException("The request timed out", "TimeoutError");
      conn.sendRawTransaction.mockRejectedValueOnce(lost);
      const start = Date.now();
      const ended = expect(new TeeSender(undefined, () => true).send(conn as unknown as Connection, "play", [resolve], signer)).rejects.toMatchObject({ name: "Error", message: lost.message, cause: lost });
      await vi.runAllTimersAsync();
      await ended;
      expect(Date.now() - start).toBeLessThanOrEqual(LOST_LOOK_MS + 250);
    }
  });

  it("a look that failed says nothing about the move: the next one does", async () => {
    const conn = connection({}, [hash(), hash()]);
    conn.getSignatureStatuses.mockRejectedValueOnce(new Error("socket closed"));
    const sender = new TeeSender(undefined, () => true);
    const sent = sender.send(conn as unknown as Connection, "resolve", [resolve], signer);
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toMatch(/^sig-/);
    await sender.send(conn as unknown as Connection, "claim_timeout", [claim], signer);
  });

  it("reads the step logger when a step confirms, so a cleared logger stays silent", async () => {
    let log: ((step: string, layer: "tee", sig: string) => void) | undefined = vi.fn();
    const fn = log as ReturnType<typeof vi.fn>;
    const conn = connection({}, [hash()]);
    const sender = new TeeSender(() => log);
    const sent = sender.send(conn as unknown as Connection, "resolve", [resolve], signer);
    log = undefined;
    await sent;
    expect(fn).not.toHaveBeenCalled();
  });
});
