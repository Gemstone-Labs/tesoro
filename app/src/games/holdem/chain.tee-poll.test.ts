import { Keypair, Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import holdemIdl from "../../lib/chain/idl/holdem.json";
import type { Holdem } from "../../lib/chain/idl/holdem.types";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { HoldemChain, keypairSigner } from "./chain";

describe("HoldemChain TEE confirmation", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const step = "check_in";
  const sig = "sig1";

  const table = { generation: 1, index: 0 };

  function setup(status: () => { err: unknown } | null = () => ({ err: null })) {
    const chain = new HoldemChain(holdemIdl as unknown as Holdem, coreIdl);
    const signer = keypairSigner(Keypair.generate());
    const sent: Transaction[] = [];
    const conn = {
      getLatestBlockhash: vi.fn(async () => ({ blockhash: Keypair.generate().publicKey.toBase58() })),
      sendRawTransaction: async (raw: Uint8Array) => {
        sent.push(Transaction.from(raw));
        return sig;
      },
      getSignatureStatuses: vi.fn(async () => ({ value: [status()] })),
      getTransaction: async () => null,
    };
    Object.assign(chain, { teeConnection: async () => conn });
    return { chain, signer, sent, conn };
  }

  it("signs distinct messages when claim_timeout repeats before the cached hash expires", async () => {
    const { chain, signer, sent, conn } = setup();
    const first = Keypair.generate().publicKey.toBase58();
    const next = Keypair.generate().publicKey.toBase58();
    conn.getLatestBlockhash.mockResolvedValueOnce({ blockhash: first })
      .mockResolvedValueOnce({ blockhash: first }).mockResolvedValue({ blockhash: next });

    const start = Date.now();
    await chain.claimTimeout(signer, table, 1_700_000_000);
    const repeated = chain.claimTimeout(signer, table, 1_700_000_000);
    await vi.runAllTimersAsync();
    await repeated;

    expect(Date.now() - start).toBeLessThan(20_000);
    expect(sent.map((tx) => tx.recentBlockhash)).toEqual([first, next]);
    expect(sent[0].serializeMessage()).not.toEqual(sent[1].serializeMessage());
    expect(sent[0].signature).not.toEqual(sent[1].signature);
  });

  it("shares one cached blockhash across check_in and claim_timeout", async () => {
    const { chain, signer, sent, conn } = setup();
    await chain.checkIn(signer, table);
    await chain.claimTimeout(signer, table, 1_700_000_000);
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
    expect(sent[0].recentBlockhash).toBe(sent[1].recentBlockhash);
  });

  it("checks immediately and confirms on the fourth poll after 750 ms", async () => {
    const start = Date.now();
    const polls: number[] = [];
    const { chain, signer } = setup(() => {
      polls.push(Date.now() - start);
      return polls.length <= 3 ? null : { err: null };
    });
    const confirmed = chain.checkIn(signer, table).then((signature) => ({ signature, elapsed: Date.now() - start }));
    await vi.runAllTimersAsync();
    expect(polls).toEqual([0, 250, 500, 750]);
    expect(await confirmed).toEqual({ signature: sig, elapsed: 750 });
  });

  it("times out after 120 unanswered polls in 30 seconds", async () => {
    const start = Date.now();
    const { chain, signer, conn } = setup(() => null);
    const rejected = expect(chain.checkIn(signer, table)).rejects.toThrow(new Error(`${step} not confirmed ${sig}`));
    await vi.runAllTimersAsync();
    await rejected;
    expect(conn.getSignatureStatuses).toHaveBeenCalledTimes(120);
    expect(Date.now() - start).toBe(30_000);
  });

  it("reports a failed status with the step and signature", async () => {
    const { chain, signer } = setup(() => ({ err: "AccountNotFound" }));
    await expect(chain.checkIn(signer, table)).rejects.toThrow(new RegExp(`^${step} failed ${sig}`));
  });
});
