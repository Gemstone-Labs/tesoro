import { Keypair, Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import blockIdl from "../../lib/chain/idl/block_puzzle.json";
import type { BlockPuzzle } from "../../lib/chain/idl/block_puzzle.types";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { BlockBurstChain, keypairSigner, tablePda } from "./live-chain";
import { blankTable } from "./live-fixtures";

describe("BlockBurstChain TEE confirmation", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  const step = "start";
  const sig = "sig1";

  const table = { generation: 1, index: 0 };

  function setup(status: () => { err: unknown } | null = () => ({ err: null })) {
    const chain = new BlockBurstChain(blockIdl as unknown as BlockPuzzle, coreIdl);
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

  it("signs distinct messages when reset_table repeats before the cached hash expires", async () => {
    const { chain, signer, sent, conn } = setup();
    const first = Keypair.generate().publicKey.toBase58();
    const next = Keypair.generate().publicKey.toBase58();
    conn.getLatestBlockhash.mockResolvedValueOnce({ blockhash: first })
      .mockResolvedValueOnce({ blockhash: first }).mockResolvedValue({ blockhash: next });

    const start = Date.now();
    await chain.resetTable(signer, tablePda(table.generation, table.index));
    const repeated = chain.resetTable(signer, tablePda(table.generation, table.index));
    await vi.runAllTimersAsync();
    await repeated;

    expect(Date.now() - start).toBeLessThan(20_000);
    expect(sent.map((tx) => tx.recentBlockhash)).toEqual([first, next]);
    expect(sent[0].serializeMessage()).not.toEqual(sent[1].serializeMessage());
    expect(sent[0].signature).not.toEqual(sent[1].signature);
  });

  it("shares one cached blockhash across start and reset_table", async () => {
    const { chain, signer, sent, conn } = setup();
    const onTx = vi.fn();
    chain.onTx = onTx;
    await chain.start(signer, table);
    await chain.resetTable(signer, tablePda(table.generation, table.index));
    expect(onTx.mock.calls).toEqual([["start", "tee", sig], ["reset_table", "tee", sig]]);
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
    expect(sent[0].recentBlockhash).toBe(sent[1].recentBlockhash);
  });

  it("sends play_hidden as before: the step logger sees only the step and signature, and nothing is written to the console", async () => {
    const { chain, signer, sent } = setup();
    const onTx = vi.fn();
    chain.onTx = onTx;
    const logs = (["log", "info", "debug", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );

    await expect(chain.play(signer, blankTable(), 0, 7n, 0, [{ piece: 1, x: 2, y: 3 }], true)).resolves.toBe(sig);
    expect(sent).toHaveLength(1);
    expect(onTx.mock.calls).toEqual([["play_hidden", "tee", sig]]);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("checks immediately and confirms on the fourth poll after 750 ms", async () => {
    const start = Date.now();
    const polls: number[] = [];
    const { chain, signer } = setup(() => {
      polls.push(Date.now() - start);
      return polls.length <= 3 ? null : { err: null };
    });
    const confirmed = chain.start(signer, table).then((signature) => ({ signature, elapsed: Date.now() - start }));
    await vi.runAllTimersAsync();
    expect(polls).toEqual([0, 250, 500, 750]);
    expect(await confirmed).toEqual({ signature: sig, elapsed: 750 });
  });

  it("times out after 120 unanswered polls in 30 seconds", async () => {
    const start = Date.now();
    const { chain, signer, conn } = setup(() => null);
    const rejected = expect(chain.start(signer, table)).rejects.toThrow(new Error(`${step} not confirmed ${sig}`));
    await vi.runAllTimersAsync();
    await rejected;
    expect(conn.getSignatureStatuses).toHaveBeenCalledTimes(120);
    expect(Date.now() - start).toBe(30_000);
  });

  it("reports a failed status with the step and signature", async () => {
    const { chain, signer } = setup(() => ({ err: "AccountNotFound" }));
    await expect(chain.start(signer, table)).rejects.toThrow(new Error(`${step} failed ${sig}: "AccountNotFound"\n`));
  });
});
