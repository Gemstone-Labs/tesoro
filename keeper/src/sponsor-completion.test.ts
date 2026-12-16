import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, VersionedTransaction, type Connection, type VersionedTransactionResponse } from "@solana/web3.js";
import { MemoryUsageStore } from "../../app/src/server/sponsor/store.ts";
import { completionEffects, recoverCompletions, type CompletionStore } from "../../app/src/server/sponsor/completion.ts";
import { closeMatchIx } from "./core-ix.ts";
import { sendIxs } from "./send.ts";
import { keeperCompletionStore } from "./sponsor-completion.ts";

const payer = Keypair.generate();
const k = () => Keypair.generate().publicKey;

function chain(store: CompletionStore, timeout = false) {
  let sent = 0;
  let proof: VersionedTransactionResponse | null = null;
  const conn = {
    getLatestBlockhash: async () => ({ blockhash: k().toBase58(), lastValidBlockHeight: 100 }),
    sendRawTransaction: async (raw: Uint8Array) => {
      const [journal] = await store.pendingCompletions();
      assert.ok(journal, "The exact signed transaction must be durable before broadcast");
      assert.equal(journal.raw, Buffer.from(raw).toString("base64"));
      sent++;
      const tx = VersionedTransaction.deserialize(raw);
      proof = { transaction: { message: tx.message, signatures: [journal.signature] }, meta: {
        err: null, fee: 5000, preBalances: tx.message.staticAccountKeys.map(() => 10_363_200), postBalances: tx.message.staticAccountKeys.map(() => 0),
      }, slot: 10, version: 0 };
      if (timeout) throw new Error("broadcast timed out after landing");
      return journal.signature;
    },
    getSignatureStatuses: async () => ({ context: { slot: 10 }, value: [{ err: null, confirmationStatus: "confirmed" }] }),
    getTransaction: async (_sig: string, opts: { commitment: string }) => { assert.equal(opts.commitment, "finalized"); return proof; },
  };
  return { conn: conn as unknown as Connection, sent: () => sent };
}

describe("keeper physical close accounting", () => {
  it("accepts an empty successful REST response after recording a completion", async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(null, { status: 204 });
      const store = keeperCompletionStore({ SUPABASE_URL: "https://test.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture" })!;
      await assert.doesNotReject(store.finishCompletion("known-close", true));
    } finally { globalThis.fetch = original; }
  });
  it("journals close_match and releases its Match", async () => {
    const store = new MemoryUsageStore();
    const matchState = k();
    const ix = closeMatchIx({ caller: payer.publicKey, matchState, matchPayer: payer.publicKey });
    await store.hold(matchState.toBase58(), 300_000n);
    await store.hold("unrelated", 900n);
    const c = chain(store);
    await sendIxs(c.conn, payer, [ix], { completion: store });
    assert.equal(c.sent(), 1);
    assert.equal(await store.held(), 900n);
    assert.deepEqual(completionEffects([ix]).closes, [matchState.toBase58()]);
  });

  it("keeps an uncertain close_match reserve and recovers without the Match inventory", async () => {
    const store = new MemoryUsageStore(), match = k();
    await store.hold(match.toBase58(), 300_000n);
    const ix = closeMatchIx({ caller: payer.publicKey, matchState: match, matchPayer: payer.publicKey });
    const c = chain(store, true);
    await assert.rejects(sendIxs(c.conn, payer, [ix], { completion: store }), /timed out/);
    assert.equal(await store.held(), 300_000n);
    assert.equal(await recoverCompletions(store, c.conn), 1);
    assert.equal(await store.held(), 0n);
    await store.hold(match.toBase58(), 300_000n);
    assert.equal(await recoverCompletions(store, c.conn), 0);
    assert.equal(await store.held(), 300_000n, "old proof cannot release a reused Match address");
  });

  it("broadcasts nothing when the durable prepare fails", async () => {
    const store = new MemoryUsageStore();
    store.prepareCompletion = async () => { throw new Error("database unavailable"); };
    const c = chain(store);
    const ix = closeMatchIx({ caller: payer.publicKey, matchState: k(), matchPayer: payer.publicKey });
    await assert.rejects(sendIxs(c.conn, payer, [ix], { completion: store }), /database unavailable/);
    assert.equal(c.sent(), 0);
  });
});
