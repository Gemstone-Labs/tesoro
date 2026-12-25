import { Keypair, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { expect, it, vi } from "vitest";
import { BlockPuzzleChain, keypairSigner } from "./chain";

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
