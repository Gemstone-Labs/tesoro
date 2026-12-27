import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TxFailedError, sendSettled } from "@/games/block-puzzle/tx";
import { UNCONFIRMED, plainError } from "../errors";

/**
 * Claiming a big prize when the network loses a reply. The chain pays a prize once, so the harm is in what the winner reads: a
 * prize that is theirs already must never be called failed. The real claim and sender run against a small chain.
 */
const s = vi.hoisted(() => ({ paid: false, base: {} as Record<string, unknown> }));
vi.mock("../chain/client", () => ({ getChain: () => ({ base: s.base, sendSignedRaw: (raw: Uint8Array, last?: number) => sendSettled(s.base as never, raw, last) }) }));
vi.mock("../chain/demo-client", () => ({ ensureSol: async () => undefined }));
vi.mock("../chain/core/tournament-state", async (orig) => ({ ...(await orig<typeof import("../chain/core/tournament-state")>()), decodeTournamentState: () => ({ bigPaid: s.paid ? 0b10 : 0 }) }));

import { claimBigPrize } from "./claim-client";

const wallet = Keypair.generate();
const kyc = Keypair.generate();
const signs = vi.fn();
const signer = {
  publicKey: wallet.publicKey,
  signMessage: async () => new Uint8Array(64),
  signSerialized: async (raw: Uint8Array) => {
    signs();
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign([wallet]);
    return tx.serialize();
  },
} as never;

/** `send`: what the network does with the transaction. It loses the reply unless told otherwise. */
function chain(send: "lands" | "drops" | "fails", { down = false } = {}) {
  const start = Date.now();
  const seen = new Map<string, unknown>();
  const height = () => 1000 + Math.floor((Date.now() - start) / 400);
  s.base = {
    getAccountInfo: async () => ({ data: Buffer.alloc(0), owner: PublicKey.default }),
    getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 1150 }),
    getTransaction: async () => null,
    sendRawTransaction: async (raw: Uint8Array) => {
      const sig = bs58.encode(VersionedTransaction.deserialize(raw).signatures[0]);
      if (send !== "drops") seen.set(sig, send === "fails" ? { InstructionError: [2, { Custom: 0 }] } : null);
      if (send === "lands") s.paid = true;
      throw new TypeError("Failed to fetch");
    },
    getEpochInfo: async () => ({ blockHeight: height() - 32, absoluteSlot: height() - 32 }),
    getSignatureStatuses: async ([sig]: string[]) => {
      if (down) throw new TypeError("Failed to fetch");
      return { context: { slot: height() }, value: [seen.has(sig) ? { confirmationStatus: "confirmed", err: seen.get(sig) } : null] };
    },
  };
}
const claim = async () => {
  const got = claimBigPrize(signer, async () => null, 3n, 1).then((sig) => ({ sig }), (error: Error) => ({ error }));
  await vi.runAllTimersAsync();
  return (await got) as { sig?: string | null; error?: Error };
};

beforeEach(() => {
  vi.useFakeTimers();
  s.paid = false;
  signs.mockClear();
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (url.endsWith("/prepare")) return Response.json({ nullifier: "ab".repeat(32), expiry: 2_000_000_000, kyc: kyc.publicKey.toBase58() });
    const tx = VersionedTransaction.deserialize(Buffer.from((JSON.parse(init.body) as { tx: string }).tx, "base64"));
    tx.sign([kyc]);
    return Response.json({ tx: Buffer.from(tx.serialize()).toString("base64") });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("claiming a big prize", () => {
  it("landed, but the reply was lost: the winner sees it claimed", async () => {
    chain("lands");
    expect((await claim()).sig).toEqual(expect.any(String));
  });
  it("never landed: the winner hears nothing happened, not that the network is busy", async () => {
    chain("drops");
    expect(plainError((await claim()).error)).toMatch(/nothing was taken/);
  });
  it("nobody can say: the winner is told to check; pressing again finds it paid, asks for no signature and says so", async () => {
    chain("lands", { down: true });
    s.base.getAccountInfo = async () => Promise.reject(new TypeError("Failed to fetch"));
    expect(plainError((await claim()).error)).toBe(UNCONFIRMED);
    chain("lands");
    signs.mockClear();
    expect(await claim()).toEqual({ sig: null });
    expect(signs).not.toHaveBeenCalled();
  });
  it("an earlier copy got there first, so this one fails on chain: the prize is the winner's all the same", async () => {
    chain("fails");
    const send = s.base.sendRawTransaction as (raw: Uint8Array) => Promise<string>;
    s.base.sendRawTransaction = (raw: Uint8Array) => ((s.paid = true), send(raw));
    expect(await claim()).toEqual({ sig: null });
  });
  it("a claim the chain refuses is still refused", async () => {
    chain("fails");
    expect((await claim()).error).toBeInstanceOf(TxFailedError);
  });
});
