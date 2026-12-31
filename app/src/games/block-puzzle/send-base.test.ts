import { Keypair, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNCONFIRMED, plainError } from "@/lib/errors";
import { BlockPuzzleChain, keypairSigner } from "./chain";
import { TxExpiredError } from "./tx";

/** The chain client with a base layer that takes every transaction. */
function rig() {
  const kp = Keypair.generate();
  const sent: string[] = [];
  const base = {
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 77 }),
    sendRawTransaction: async (raw: Uint8Array) => {
      const sig = bs58.encode(VersionedTransaction.deserialize(raw).signatures[0]);
      sent.push(sig);
      return sig;
    },
    getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [{ confirmationStatus: "confirmed", err: null }] }),
  };
  const chain = Object.assign(Object.create(BlockPuzzleChain.prototype) as BlockPuzzleChain, { base });
  const ix = SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: kp.publicKey, lamports: 1 });
  return { sent, send: (before?: Parameters<BlockPuzzleChain["sendBase"]>[2]) => chain.sendBase(keypairSigner(kp), [ix], before) };
}

it("tells the signature and the last block that can hold it before the transaction goes out", async () => {
  const { sent, send } = rig();
  const before = vi.fn(async () => expect(sent).toEqual([]));
  const sig = await send(before);
  expect(before.mock.calls).toEqual([[sig, 77]]);
  expect(sent).toEqual([sig]);
});

it("sends nothing when that is refused", async () => {
  const { sent, send } = rig();
  await expect(send(() => Promise.reject(new Error("another tab")))).rejects.toThrow("another tab");
  expect(sent).toEqual([]);
});

describe("a reply the page never got", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A base layer that loses every reply to a send. `lands`: the transaction got there anyway. */
  function lossy({ lands, down = false }: { lands: boolean; down?: boolean }) {
    const kp = Keypair.generate();
    const start = Date.now();
    const landed = new Set<string>();
    const height = () => 1000 + Math.floor((Date.now() - start) / 400);
    const unlessDown = async <T>(value: () => T) => {
      if (down) throw new TypeError("Failed to fetch");
      return value();
    };
    const base = {
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1150 }),
      sendRawTransaction: async (raw: Uint8Array) => {
        if (lands) landed.add(bs58.encode(VersionedTransaction.deserialize(raw).signatures[0]));
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
      getEpochInfo: () => unlessDown(() => ({ blockHeight: height() - 32, absoluteSlot: height() - 32 })),
      getSignatureStatuses: ([sig]: string[]) => unlessDown(() => ({ context: { slot: height() }, value: [landed.has(sig) ? { confirmationStatus: "confirmed", err: null } : null] })),
    };
    const chain = Object.assign(Object.create(BlockPuzzleChain.prototype) as BlockPuzzleChain, { base });
    const ix = SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: kp.publicKey, lamports: 1 });
    return async () => {
      const got = chain.sendBase(keypairSigner(kp), [ix]).then((sig) => ({ sig: landed.has(sig) }), (error: Error) => ({ error }));
      await vi.runAllTimersAsync();
      return got;
    };
  }

  it("the transaction landed: the page finds it, and nothing is called failed", async () => {
    expect(await lossy({ lands: true })()).toEqual({ sig: true });
  });
  it("it never landed: once it no longer can, the Player hears that nothing was taken", async () => {
    const got = (await lossy({ lands: false })()) as { error: Error };
    expect(got.error).toBeInstanceOf(TxExpiredError);
    expect(plainError(got.error)).toMatch(/nothing was taken/);
  });
  it("nobody can say: the Player is told to check before trying again, never that it failed", async () => {
    const got = (await lossy({ lands: true, down: true })()) as { error: Error };
    expect(plainError(got.error)).toBe(UNCONFIRMED);
  });
});
