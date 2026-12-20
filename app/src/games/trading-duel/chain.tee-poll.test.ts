import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import duelIdl from "../../lib/chain/idl/trading_duel.json";
import type { TradingDuel } from "../../lib/chain/idl/trading_duel.types";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { TradingDuelChain, keypairSigner } from "./chain";

describe("TradingDuelChain TEE confirmation", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const step = "check_in";
  const sig = "sig1";

  function send(status: () => { err: unknown } | null) {
    const chain = new TradingDuelChain(duelIdl as unknown as TradingDuel, coreIdl);
    const signer = keypairSigner(Keypair.generate());
    const ix = SystemProgram.transfer({
      fromPubkey: signer.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1,
    });
    const getSignatureStatuses = vi.fn(async () => ({ value: [status()] }));
    const conn = {
      getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58() }),
      sendRawTransaction: async () => sig,
      getSignatureStatuses,
      getTransaction: async () => null,
    };
    Object.assign(chain, { teeConnection: async () => conn });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- exercise the private sender directly
    const result: Promise<string> = (chain as any).sendTee(step, [ix], signer);
    return { result, getSignatureStatuses };
  }

  function rollup() {
    const chain = new TradingDuelChain(duelIdl as unknown as TradingDuel, coreIdl);
    const signer = keypairSigner(Keypair.generate());
    const table = Keypair.generate().publicKey;
    const first = { blockhash: Keypair.generate().publicKey.toBase58() };
    const next = { blockhash: Keypair.generate().publicKey.toBase58() };
    const getLatestBlockhash = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(first).mockResolvedValue(next);
    const sent: Transaction[] = [];
    const conn = {
      getLatestBlockhash,
      sendRawTransaction: async (raw: Uint8Array) => {
        const tx = Transaction.from(raw);
        sent.push(tx);
        return tx.signature!.toString("hex");
      },
      getSignatureStatuses: async () => ({ value: [{ err: null }] }),
    };
    Object.assign(chain, { teeConnection: async () => conn });
    return { chain, signer, table, getLatestBlockhash, sent };
  }

  it("signs distinct messages for two reset_table calls within 20 seconds even when the rollup repeats its hash", async () => {
    const { chain, signer, table, sent } = rollup();
    const start = Date.now();
    const first = await chain.resetTable(signer, table);
    const second = chain.resetTable(signer, table);
    await vi.runAllTimersAsync();
    expect(await second).not.toBe(first);
    expect(Date.now() - start).toBeLessThan(20_000);
    expect(sent[1].serializeMessage()).not.toEqual(sent[0].serializeMessage());
  });

  it("shares one cached blockhash across different steps", async () => {
    const { chain, signer, table, getLatestBlockhash, sent } = rollup();
    await chain.voidTable(signer, table, Keypair.generate().publicKey);
    await chain.resetTable(signer, table);
    expect(getLatestBlockhash).toHaveBeenCalledTimes(1);
    expect(sent[1].recentBlockhash).toBe(sent[0].recentBlockhash);
  });

  it("checks immediately and confirms on the fourth poll after 750 ms", async () => {
    const start = Date.now();
    const polls: number[] = [];
    const { result } = send(() => {
      polls.push(Date.now() - start);
      return polls.length <= 3 ? null : { err: null };
    });
    const confirmed = result.then((signature) => ({ signature, elapsed: Date.now() - start }));
    await vi.runAllTimersAsync();
    expect(polls).toEqual([0, 250, 500, 750]);
    expect(await confirmed).toEqual({ signature: sig, elapsed: 750 });
  });

  it("times out after 120 unanswered polls in 30 seconds", async () => {
    const start = Date.now();
    const { result, getSignatureStatuses } = send(() => null);
    const rejected = expect(result).rejects.toThrow(new Error(`${step} not confirmed ${sig}`));
    await vi.runAllTimersAsync();
    await rejected;
    expect(getSignatureStatuses).toHaveBeenCalledTimes(120);
    expect(Date.now() - start).toBe(30_000);
  });

  it("reports a failed status with the step and signature", async () => {
    const { result } = send(() => ({ err: "AccountNotFound" }));
    await expect(result).rejects.toThrow(new RegExp(`^${step} failed ${sig}`));
  });
});
