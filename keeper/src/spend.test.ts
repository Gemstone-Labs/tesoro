import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Keypair, PublicKey, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import anchor from "@coral-xyz/anchor";
import { Budget, OWED_LAMPORTS, SETTLE_MS, act, type SpendLine, type Waits } from "./act.ts";
import { costOf, fileSpendLog, jobBudget } from "./spend.ts";

const dir = () => mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "spend-"));
const HOUR = 3_600_000;

/** Two timer jobs on one wallet: `costs` is what the chain says each transaction took. */
function wallet(cap: number, path = dir()) {
  const costs = new Map<string, number>();
  const alerts: string[] = [];
  const job = () => {
    const budget = new Budget(cap, { log: fileSpendLog(path), costOf: async (sig) => costs.get(sig) ?? "never seen", alert: async (key) => alerts.push(key) });
    const send = (sig: string, cost: number | null, waits?: Waits, fails = false) =>
      act({ settings: { dryRun: false } as never, budget }, "test", "-", sig, async () => {
        await budget.sending(sig);
        if (cost !== null) costs.set(sig, cost);
        if (fails) throw new Error("refused");
        return sig;
      }, waits);
    return { budget, send };
  };
  return { job, costs, alerts, path };
}

describe("the hourly spend cap", () => {
  it("holds back what may wait and never what is owed to a Player, which alerts above the cap", async () => {
    const w = wallet(100);
    const { budget, send } = w.job();
    assert.equal((await send("open", 60, { atMost: 60 })).ok, true);
    assert.equal((await send("open 2", 60, { atMost: 60 })).detail, "budget");
    assert.equal((await send("prizes", 30, { atMost: 30, upTo: 0.8 })).detail, "budget", "prizes leave a part of the cap free");
    assert.deepEqual(w.alerts, []);
    assert.equal((await send("refund", 70)).ok, true);
    assert.equal((await send("cash-out", 70)).ok, true);
    assert.equal(budget.spentLastHour(), 200);
    assert.ok(w.alerts.length && w.alerts.every((key) => key === "over-cap"));
  });

  it("counts each transaction's own cost, a failed one's too, over every job and run", async () => {
    const w = wallet(1_000);
    const [sweep, tournament] = [w.job(), w.job()];
    await Promise.all([sweep.send("a", 40), tournament.send("b", 25, undefined, true)]);
    await w.job().send("c", 0);
    assert.deepEqual([sweep, tournament, w.job()].map((j) => j.budget.spentLastHour()), [65, 65, 65]);
  });

  it("counts the most an action may cost until its cost is known, and nothing for one that never landed", async () => {
    const w = wallet(100);
    const { budget, send } = w.job();
    await send("slow", null, { atMost: 30 });
    assert.equal(budget.spentLastHour(), 30);
    w.costs.set("slow", 12);
    await budget.settle();
    assert.equal(budget.spentLastHour(), 12);
    fileSpendLog(w.path).append({ at: Date.now() - 200_000, sig: "lost", atMost: 50 });
    assert.equal(budget.spentLastHour(), 62);
    await budget.settle();
    assert.equal(budget.spentLastHour(), 12);
  });

  it("reads the later costs when one cannot be read", async () => {
    for (const broken of [() => Promise.reject(new Error("429")), () => new Promise<never>(() => {})]) {
      const log = fileSpendLog(dir());
      for (const sig of ["broken", "a", "b"]) log.append({ at: Date.now(), sig, atMost: 1_000 });
      const budget = new Budget(5_000, { log, costOf: async (sig) => (sig === "broken" ? broken() : 7) });
      await budget.settle();
      assert.equal(budget.spentLastHour(), 1_014);
    }
  });

  it("counts a payment owed to a Player at its most while its cost cannot be read, so openings wait", async () => {
    const budget = new Budget(100 * OWED_LAMPORTS, { log: fileSpendLog(dir()), costOf: async () => Promise.reject(new Error("the RPC is down")) });
    const send = (sig: string, cost?: Waits) => act({ settings: { dryRun: false } as never, budget }, "test", "-", sig, () => budget.sending(sig), cost);
    for (let i = 0; i < 100; i++) assert.equal((await send(`refund ${i}`)).ok, true);
    assert.equal(budget.spentLastHour(), 100 * OWED_LAMPORTS);
    assert.equal((await send("open", { atMost: 1 })).detail, "budget");
    // One that says what it may cost counts as that, and still never waits.
    assert.equal((await send("prizes", { atMost: 3 * OWED_LAMPORTS, owed: true })).ok, true);
    assert.equal(budget.spentLastHour(), 103 * OWED_LAMPORTS);
  });

  it("goes on after a few seconds when the RPC does not say what a transaction cost", async () => {
    const budget = new Budget(100, { log: fileSpendLog(dir()), costOf: () => new Promise(() => {}) });
    const started = Date.now();
    const r = await act({ settings: { dryRun: false } as never, budget }, "test", "-", "refund", () => budget.sending("refund"));
    assert.equal(r.ok, true);
    assert.ok(Date.now() - started < SETTLE_MS + 2_000);
  });

  it("sends only what is owed when the spend cannot be written down, and says so", async () => {
    const w = wallet(100);
    const { send } = w.job();
    chmodSync(w.path, 0o500);
    try {
      const waits = await send("open", 1, { atMost: 1 });
      assert.match(waits.detail, /the spend log cannot be written/);
      assert.equal(w.costs.has("open"), false);
      assert.equal((await send("refund", 1)).ok, true);
      assert.deepEqual([...new Set(w.alerts)], ["spend-log"]);
    } finally {
      chmodSync(w.path, 0o700);
    }
  });
});

describe("the spend log", () => {
  it("skips a damaged line, reports it and loses no other", async () => {
    const w = wallet(1_000);
    const { budget, send } = w.job();
    await send("a", 10);
    const [file] = readdirSync(w.path);
    appendFileSync(join(w.path, file), `\n{"at":${Date.now()},"sig":"torn","lam`);
    appendFileSync(join(w.path, file), `\n{"at":${Date.now()},"sig":"negative","lamports":-5}`);
    await send("b", 7);
    assert.equal(budget.spentLastHour(), 17);
    assert.deepEqual([...new Set(w.alerts)], ["spend-log-damaged"]);
  });

  it("lets a spend go after an hour, across midnight too", () => {
    const log = fileSpendLog(dir());
    const midnight = Date.UTC(2026, 11, 26);
    const line = (at: number): SpendLine => ({ at, sig: String(at), lamports: 1 });
    for (const at of [midnight - HOUR - 1, midnight - 10, midnight + 10]) log.append(line(at));
    assert.deepEqual(log.since(midnight + 20 - HOUR, midnight + 20).lines, [line(midnight - 10), line(midnight + 10)]);
  });
});

describe("what a transaction cost", () => {
  const payer = Keypair.generate();
  const other = Keypair.generate().publicKey;
  const cost = (staticAccountKeys: PublicKey[], preBalances: number[], postBalances: number[]) =>
    costOf({ getTransaction: async () => ({ meta: { preBalances, postBalances }, transaction: { message: { staticAccountKeys } } }) } as never, payer.publicKey)("sig");

  it("is what the wallet lost in it: nothing when rent came back or somebody else paid", async () => {
    assert.equal(await cost([payer.publicKey, other], [100, 5], [80, 25]), 20);
    assert.equal(await cost([payer.publicKey, other], [100, 5], [130, 0]), 0);
    assert.equal(await cost([other], [100], [80]), 0);
  });

  it("is nothing only for one the chain never saw, not for one it cannot give yet", async () => {
    const asked = (status: unknown) => costOf({ getTransaction: async () => null, getSignatureStatuses: async () => ({ value: [status] }) } as never, payer.publicKey)("sig");
    assert.equal(await asked(null), "never seen");
    assert.equal(await asked({ slot: 5, err: null }), null);
    const w = dir();
    const log = fileSpendLog(w);
    // Signed long ago by this machine's clock, which may have jumped.
    log.append({ at: Date.now() - 200_000, sig: "landed", atMost: 50 });
    const budget = new Budget(100, { log, costOf: async () => asked({ slot: 5, err: null }) });
    await budget.settle();
    assert.equal(budget.spentLastHour(), 50);
  });

  it("is written down under the transaction's signature before it goes out", async () => {
    const path = dir();
    const seen: SpendLine[][] = [];
    const conn = {
      sendRawTransaction: async () => (seen.push(fileSpendLog(path).since(0, Date.now()).lines), "sig"),
      getTransaction: async () => null,
      getSignatureStatuses: async () => ({ value: [null] }),
    } as unknown as Connection;
    const budget = jobBudget({ hourlyCapLamports: 100 }, conn, payer.publicKey, async () => true, path);
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: other, lamports: 1 }));
    tx.sign(payer);
    await act({ settings: { dryRun: false } as never, budget }, "test", "-", "send", () => conn.sendRawTransaction(tx.serialize()), { atMost: 9 });
    assert.deepEqual(seen.map((lines) => lines.map(({ sig, atMost }) => ({ sig, atMost }))), [[{ sig: anchor.utils.bytes.bs58.encode(tx.signature!), atMost: 9 }]]);
    assert.equal(budget.spentLastHour(), 9);
  });
});
