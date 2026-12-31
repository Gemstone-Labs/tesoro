import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Keypair, TransactionInstruction, VersionedTransaction, type PublicKey } from "@solana/web3.js";
import { claimBigIxs, drawCallbackIx, excludeIx } from "../../app/src/lib/chain/core/tournament-ix.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import { cosignClaim, prepareClaim, type CosignDeps } from "../../app/src/server/kyc/cosign.ts";
import { diditKycProvider } from "../../app/src/server/kyc/didit.ts";
import { receiveKycWebhook } from "../../app/src/server/kyc/routes.ts";
import { MemoryKycStore } from "../../app/src/server/kyc/store.ts";
import { checkReserve, devnetSetup } from "./paid-devnet.ts";
import { BOT_PURCHASES, botScores, botPurchase, botCashOut } from "./paid-bots.ts";
import { readWallet, readCore } from "../../app/src/lib/chain/core/state.ts";
import { CORE_ID, reservePda, poolPda, rolloverPda, shardPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import { ORAO_PROGRAM_ID, oraoFulfilledData } from "../../app/src/lib/chain/core/orao.ts";
import { TOKEN_PROGRAM_ID, ataOf, createAtaIdempotentIx } from "../../app/src/lib/chain/core/token.ts";
import { bigFlag, decodeTxpRecord, readShards, readTournaments, smallIsDone, type TournamentState } from "../../app/src/lib/chain/core/tournament-state.ts";
import { oraoRandomness, recomputeDraw } from "../../app/src/lib/tournament/draw-check.ts";
import { indexTournament, keepSealedRecords, keptRecords, tournamentEvents, tournamentScan } from "../../app/src/server/tournament/history.ts";
import type { Rpc } from "../../app/src/server/history/rpc.ts";
import { Budget, type SpendLine } from "./act.ts";
import { CoreSvm, SHORT, USDO, coreBuilt, realOrao, type Player } from "./core-svm.ts";
import { PAYOUT_SHARE, PRIZE_LAMPORTS, fileAskMemo, memoryAskMemo, tournamentRun, type AskMemo, type DrawLimits, type TournamentDeps, type TournamentHistory } from "./tournament-run.ts";

/**
 * The Tournament run against the real tesoro_core in LiteSVM (spec Testing Decisions, "Keeper `node --test`"): every step
 * planned from the chain, every step safe after a restart. A "crash" lands a transaction and then throws, as a keeper killed
 * before it saw the confirmation; the next run must plan from what landed.
 */

/** The app's throwaway Postgres (pglite + the history migrations). Loaded by a computed path: it belongs to the app's build, not the keeper's. */
const testDb = async (): Promise<{ rpc: Rpc }> => {
  const path = "../../app/src/server/history/test-db.ts";
  return (await import(path)).testDb();
};

const SOL = 1_000_000_000n;
// LiteSVM's rent rate is above mainnet's: ORAO's 749-byte request holds 4,455,160 lamports here (2,258,275 on mainnet), so
// a real ORAO ask costs ~4.76M lamports in these tests and the keeper's mainnet cap (3,000,000) would refuse it.
const LIMITS: DrawLimits = { magicblockMaxLamports: 1_000_000n, oraoMaxLamports: 10_000_000n };

interface Harness {
  run(o?: { crashAfter?: number; memo?: AskMemo; limits?: DrawLimits; budget?: Budget; missRecord?: boolean; missRecordsOf?: PublicKey; changeAccount?: boolean; offline?: boolean; short?: boolean; noMail?: boolean; alertsUnsaved?: boolean }): Promise<{ sent: number; crashed: boolean; attempts: number; error: string | null }>;
  alerts: string[];
  keeper: Keypair;
}

/** The keeper's history over LiteSVM's transactions and a throwaway Postgres. */
const svmHistory = (w: CoreSvm, rpc: Rpc): TournamentHistory => ({
  kept: async (n) => (await tournamentScan(rpc, n)).records,
  keep: (n, records) => keepSealedRecords(rpc, n, records),
  index: (n, finished) => indexTournament(w.historyChain(), rpc, n, { finished }),
  done: async (n) => (await tournamentScan(rpc, n)).done,
});

function harness(w: CoreSvm, rpc?: Rpc): Harness {
  const keeper = Keypair.generate();
  w.airdrop(keeper.publicKey, 100n * SOL);
  const alerts: string[] = [];
  const sharedMemo = memoryAskMemo();
  const told = new Map<string, number>();
  return {
    keeper,
    alerts,
    async run(o = {}) {
      let landed = 0;
      let attempts = 0;
      const budget = o.budget ?? new Budget(1e15);
      const deps: TournamentDeps = {
        read: () => readCore(w.reader()),
        tournaments: (ns) => readTournaments(w.reader(), ns),
        records: async (n) => {
          const rows = w.records(n).slice(o.missRecord ? 1 : 0).map((k) => decodeTxpRecord(k, w.info(k)!.data)).filter((r) => !o.missRecordsOf?.equals(r.account));
          if (o.changeAccount && rows.length) rows[0].account = keeper.publicKey;
          return rows;
        },
        shards: (n) => readShards(w.reader(), n),
        infos: async (keys) => keys.map((k) => w.info(k)),
        async send(ixs, units) {
          attempts += 1;
          if (o.offline) throw new Error("fetch failed");
          await budget.sending(`sig-${attempts}`);
          w.send(ixs, keeper, o.short ? 1_000 : units);
          landed += 1;
          if (o.crashAfter !== undefined && landed >= o.crashAfter) throw new Error("keeper killed after the transaction landed");
          return `sig-${landed}`;
        },
        memo: o.memo ?? sharedMemo,
        limits: o.limits ?? LIMITS,
        // Once a day per key, as the CLI's alert box does.
        alert: async (key, title) => {
          if (o.noMail) return false;
          if (o.alertsUnsaved) throw new Error("ENOSPC: no space left on device");
          if (w.now - (told.get(key) ?? -86_400) >= 86_400) alerts.push(title), told.set(key, w.now);
          return true;
        },
        history: rpc && svmHistory(w, rpc),
      };
      const ctx = { settings: { dryRun: false, hourlyCapLamports: 1e15 }, budget, payer: keeper, now: w.now } as never;
      let error: string | null = null;
      await tournamentRun(ctx, deps).catch((e: Error) => {
        if (!/failed: see the log$/.test(e.message)) throw e;
        error = e.message;
      });
      return { sent: landed, crashed: o.crashAfter !== undefined && landed >= o.crashAfter, attempts, error };
    },
  };
}

/** Wallets whose USDO address needs at least 11 tries (1 wallet in 1,024); each try costs compute twice per payout. */
const COSTLY_WALLET_SEEDS = [1889, 2002, 2206, 3890, 4187];
const costlyWallet = (i: number) => Keypair.fromSeed(Uint8Array.from(Buffer.from(i.toString(16).padStart(64, "0"), "hex")));

const tournament = async (w: CoreSvm, n: bigint): Promise<TournamentState> => (await readTournaments(w.reader(), [n]))[0]!;
const programId = CORE_ID.toBytes();

describe("the Tournament run in LiteSVM", { skip: coreBuilt() ? false : "needs target/deploy/tesoro_core.so (or TESORO_CORE_SO)" }, () => {
  it("rehearses five bot purchases, four 25 USDO payouts, a big claim, rollover and cash-outs with the devnet setup", async () => {
    const w = CoreSvm.beforeSetup();
    const setup = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
    setup.sign([w.admin]);
    w.sendSigned(setup);
    const { rpc } = await testDb();
    const k = harness(w, rpc);
    const players = BOT_PURCHASES.map(() => w.player());
    const balances = () => checkReserve(w.info(reservePda()), w.info(usdoMintPda()), w.usdcMint);
    for (const [i, player] of players.entries()) {
      const wallet = player.wallet.publicKey;
      const amount = BOT_PURCHASES[i] * USDO;
      w.fundUsdc(wallet, amount);
      w.send(botPurchase(await readWallet(w.reader(), wallet), wallet, i, w.now), player.wallet);
      const after = await readWallet(w.reader(), wallet);
      assert.equal(after.account!.gemas, amount);
      assert.equal(after.usdc, 0n);
    }
    const pool = 331_500_000n;
    assert.equal(w.pool(1n), pool);
    assert.deepEqual(balances(), { reserve: pool, supply: pool });

    // Fixture boundary: the Games' individual settlement suites exercise these wins. No live games or VRF here.
    const scores = botScores();
    assert.deepEqual(scores, [6000n, 6000n, 151n, 62n, 37n]);
    await w.credit(1n, players.map((p, i) => ({ account: p.account, txp: scores[i] })), pool, w.admin.publicKey);
    const t = await tournament(w, 1n);
    assert.equal(t.backup, true);
    w.setTime(t.end + t.rules.sealGraceSecs);
    await k.run();
    const sealed = await tournament(w, 1n);
    assert.equal(sealed.totalTxp, 12_250n);
    w.setTime(sealed.sealedAt + t.rules.reviewSecs);
    await k.run();
    assert.equal((await tournament(w, 1n)).req.asked, "magicblock");
    w.send([drawCallbackIx(1n, 0n, new Uint8Array(32).fill(42))], w.admin);
    await k.run();
    const drawn = await tournament(w, 1n);
    assert.equal(drawn.frozen, 232_750_000n);
    assert.equal(drawn.plan.smallCount, 4);
    assert.ok(smallIsDone(drawn, 0));
    const paid = () => players.reduce((sum, p) => sum + w.usdo(p.wallet.publicKey), 0n);
    assert.equal(paid(), 100n * USDO);

    const winner = players.find((p) => p.account.equals(drawn.bigWinners[0]!))!;
    const wallet = winner.wallet.publicKey;
    const deps: CosignDeps = { kyc: w.kyc, provider: { name: "test" }, nullifierSecret: new Uint8Array(32).fill(3), store: new MemoryKycStore(), confirmNetwork: async () => undefined, kycBalance: async () => Number(w.lamports(w.kyc.publicKey)), now: () => w.now };
    await deps.store.putSession("bot", wallet.toBase58(), "test");
    await deps.store.result("bot", "verified", "bot", null);
    const prep = await prepareClaim(deps, wallet.toBase58(), 1n);
    const claim = claimBigIxs({ n: 1n, prize: 0, wallet, kyc: w.kyc.publicKey, payer: wallet, nullifier: Buffer.from(prep.nullifier, "hex"), expiry: prep.expiry, usdoMint: usdoMintPda() });
    const unsigned = compileTx(wallet, w.blockhash(), claim, { units: 200_000 });
    const signed = VersionedTransaction.deserialize(Buffer.from((await cosignClaim(deps, Buffer.from(unsigned.serialize()).toString("base64"))).tx, "base64"));
    signed.sign([winner.wallet]);
    w.sendSigned(signed);
    assert.equal(paid(), 158_187_500n);
    w.setTime(drawn.drawnAt + t.rules.claimSecs + 1);
    await k.run();
    assert.equal(w.rollover(), pool - paid());
    for (const player of players) {
      const key = player.wallet.publicKey;
      const amount = w.usdo(key);
      if (!amount) continue;
      w.send(botCashOut(await readWallet(w.reader(), key), key), player.wallet);
      assert.equal((await readWallet(w.reader(), key)).usdc, amount * 95n / 100n);
    }
    assert.equal(paid(), 0n);
    assert.deepEqual(balances(), { reserve: 173_312_500n, supply: 173_312_500n });
  });

  it("pays small prizes to wallets whose USDO address takes the most tries to derive", async () => {
    const w = CoreSvm.beforeSetup();
    const setup = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
    setup.sign([w.admin]);
    w.sendSigned(setup);
    const k = harness(w);
    const players = COSTLY_WALLET_SEEDS.map((i) => w.player(costlyWallet(i)));
    const pool = 331_500_000n;
    await w.credit(1n, players.map((p, i) => ({ account: p.account, txp: botScores()[i] })), pool, w.admin.publicKey);
    const t = await tournament(w, 1n);
    w.setTime(t.end + t.rules.sealGraceSecs);
    await k.run();
    w.setTime((await tournament(w, 1n)).sealedAt + t.rules.reviewSecs);
    await k.run();
    w.send([drawCallbackIx(1n, 0n, new Uint8Array(32).fill(42))], w.admin);
    await k.run();
    const drawn = await tournament(w, 1n);
    assert.deepEqual(Array.from({ length: drawn.plan.smallCount }, (_, i) => smallIsDone(drawn, i)), [true, true, true, true]);
    assert.equal(players.reduce((sum, p) => sum + w.usdo(p.wallet.publicKey), 0n), 100n * USDO);
  });

  /** Tournament 1 drawn over five equal winners, its small prizes due; `gone` won prize 0 and `other` owns their USDO account now. */
  async function smallPrizesDue(claimSecs = SHORT.claimSecs) {
    const w = CoreSvm.create({ settings: { ...SHORT, claimSecs } });
    const k = harness(w);
    const players = Array.from({ length: 5 }, () => w.player());
    await k.run();
    await w.credit(1n, players.map((p) => ({ account: p.account, txp: 4_000n })), 380n * USDO, w.admin.publicKey);
    const t = await tournament(w, 1n);
    w.setTime(t.end + t.rules.sealGraceSecs);
    await k.run();
    w.setTime((await tournament(w, 1n)).sealedAt + t.rules.reviewSecs);
    await k.run();
    w.send([drawCallbackIx(1n, 0n, new Uint8Array(32).fill(42))], w.admin);

    const line = w.records(1n).map((key) => decodeTxpRecord(key, w.info(key)!.data)).map((r) => ({ address: r.address.toBase58(), account: r.account.toBase58(), txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded }));
    const { randomness, totalTxp, plan } = await tournament(w, 1n);
    const small = (await recomputeDraw({ programId, n: 1n, randomness, totalTxp, plan }, line)).filter((d) => d.kind === "small");
    const wonBy = (p: Player) => small.filter((d) => d.record!.account === p.account.toBase58()).length;
    const gone = players.find((p) => p.account.toBase58() === small.find((d) => d.arg === 0)!.record!.account)!;
    const other = Keypair.generate();
    w.airdrop(other.publicKey, SOL);
    const usdo = ataOf(gone.wallet.publicKey, usdoMintPda());
    const handOver = (from: Keypair, to: PublicKey) =>
      new TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [{ pubkey: usdo, isSigner: false, isWritable: true }, { pubkey: from.publicKey, isSigner: true, isWritable: false }],
        data: Buffer.concat([Buffer.from([6, 2, 1]), to.toBuffer()]),
      });
    assert.ok(wonBy(gone) < small.length, "somebody else won a small prize too");
    return {
      w, k, plan, gone, small, unpaid: wonBy(gone), total: small.length,
      giveAway: () => w.send([createAtaIdempotentIx(gone.wallet.publicKey, gone.wallet.publicKey, usdoMintPda()), handOver(gone.wallet, other.publicKey)], gone.wallet),
      giveBack: () => w.send([handOver(other, gone.wallet.publicKey)], other),
      /** Small prizes marked paid on the chain, and what the winners hold: always the same money. */
      async paid() {
        const now = await tournament(w, 1n);
        const marked = small.filter((d) => smallIsDone(now, d.arg)).length;
        assert.equal(players.reduce((sum, p) => sum + w.usdo(p.wallet.publicKey), 0n), BigInt(marked) * plan.smallPrize);
        return marked;
      },
      expire: async () => w.setTime((await tournament(w, 1n)).drawnAt + t.rules.claimSecs + 1),
    };
  }

  it("keeps failing while a refusal is the keeper's to fix, alerted or not", async () => {
    const { k, total, paid } = await smallPrizesDue();
    await k.run({ crashAfter: 1 });
    const short = await k.run({ short: true });
    assert.ok(short.attempts > 1, "each prize was tried on its own");
    assert.deepEqual(k.alerts, [`Tournament 1: ${total} small prize(s) refused`]);
    for (const r of [short, await k.run({ short: true })]) assert.match(r.error ?? "", /Tournament\(s\) 1 failed/);
    const fixed = await k.run();
    assert.deepEqual([fixed.error, await paid()], [null, total]);
  });

  it("pays every other small prize when one winner's USDO account cannot take theirs", async () => {
    const { w, k, plan, unpaid, total, giveAway, paid, expire } = await smallPrizesDue();
    giveAway();
    assert.notEqual((await k.run({ noMail: true })).error, null, "nobody was told");
    assert.equal((await k.run()).error, null, "the founders are told, and only the winner can fix it");
    assert.equal(await paid(), total - unpaid);
    assert.deepEqual(k.alerts, [`Tournament 1: ${unpaid} small prize(s) refused`]);
    await k.run();
    assert.equal(k.alerts.length, 1, "one alert a day");

    // At the end of the claim window exactly the unpaid small prizes and the unclaimed big ones go to the Rollover.
    const left = BigInt(unpaid) * plan.smallPrize + plan.grand + plan.bigEach * BigInt(plan.bigCount);
    assert.equal(w.pool(1n), left);
    const rollover = w.rollover();
    await expire();
    await k.run();
    assert.equal((await tournament(w, 1n)).stage, "closed");
    assert.equal(w.rollover() - rollover, left);
    assert.deepEqual(k.alerts.slice(1), ["Tournament 1: unpaid small prizes go to the Rollover"]);
  });

  it("fails the run while a small prize's record is missing from the list, and pays the other prizes", async () => {
    const { k, gone, unpaid, total, paid } = await smallPrizesDue();
    await k.run({ crashAfter: 1 });
    for (let i = 0; i < 2; i++) {
      assert.match((await k.run({ missRecordsOf: gone.account })).error ?? "", /Tournament\(s\) 1 failed/);
      assert.equal(await paid(), total - unpaid);
    }
    assert.deepEqual([(await k.run()).error, await paid()], [null, total]);
  });

  it("does not let a refusal only the winner can fix hide a prize whose record is missing", async () => {
    const { w, k, gone, small, giveAway } = await smallPrizesDue();
    giveAway();
    const missing = small.map((d) => d.record!.account).find((a) => a !== gone.account.toBase58())!;
    await k.run({ crashAfter: 1 });
    const account = w.records(1n).map((key) => decodeTxpRecord(key, w.info(key)!.data).account).find((a) => a.toBase58() === missing)!;
    assert.match((await k.run({ missRecordsOf: account })).error ?? "", /Tournament\(s\) 1 failed/);
    assert.equal((await k.run()).error, null);
  });

  it("rolls unpaid small prizes over only once their alert is saved", async () => {
    const { w, k, giveAway, expire } = await smallPrizesDue();
    giveAway();
    await k.run();
    await expire();
    assert.match((await k.run({ alertsUnsaved: true })).error ?? "", /Tournament\(s\) 1 failed/);
    assert.equal((await tournament(w, 1n)).stage, "drawn");
    assert.equal((await k.run()).error, null);
    assert.deepEqual([(await tournament(w, 1n)).stage, k.alerts.slice(1)], ["closed", ["Tournament 1: unpaid small prizes go to the Rollover"]]);
  });

  it("stops at a failure that says nothing about a prize, and pays them all on the next run", async () => {
    const { k, total, paid } = await smallPrizesDue();
    // The big prizes resolve first, so the small ones are what the outage meets.
    await k.run({ crashAfter: 1 });
    assert.equal(await paid(), 0);
    const r = await k.run({ offline: true });
    assert.deepEqual([r.sent, r.attempts], [0, 1], "no prize is tried on its own while the network is down");
    assert.match(r.error ?? "", /Tournament\(s\) 1 failed/);
    assert.deepEqual([await paid(), k.alerts], [0, []]);
    await k.run();
    assert.deepEqual([await paid(), k.alerts], [total, []]);
  });

  it("spreads the small prizes over the hours the cap allows: alerted, no failure, none lost", async () => {
    const { k, total, paid } = await smallPrizesDue(86_400);
    await k.run({ crashAfter: 1 });
    // The cap allows one lamport less than all of them may cost, so the last transaction waits.
    let lines: SpendLine[] = [];
    const log = { append: (l: SpendLine) => void lines.push(l), since: (at: number) => ({ lines: lines.filter((l) => l.at >= at), damaged: 0 }) };
    const budget = () => new Budget((total * PRIZE_LAMPORTS - 1) / PAYOUT_SHARE, { log });
    const held = await k.run({ budget: budget() });
    const first = await paid();
    assert.ok(first > 0 && first < total, `${first} of ${total} paid under the cap`);
    assert.equal(held.error, null);
    assert.deepEqual(k.alerts, ["Tournament 1: the small prizes are paid over the next hours"]);
    assert.deepEqual([(await k.run({ budget: budget() })).error, await paid()], [null, first], "a minute later");
    lines = lines.map((l) => ({ ...l, at: l.at - 3_600_001 }));
    assert.deepEqual([(await k.run({ budget: budget() })).error, await paid()], [null, total]);
  });

  it("holds small prizes back only while the cap can still pay them before their claim window ends", async () => {
    const { w, k, total, paid, expire } = await smallPrizesDue(86_400);
    await k.run({ crashAfter: 1 });
    const cap = 10 * PRIZE_LAMPORTS;
    const spent = () => new Budget(cap, { log: { append() {}, since: (at: number) => ({ lines: [{ at, sig: "refunds", lamports: cap }], damaged: 0 }) } });
    const until = (await tournament(w, 1n)).drawnAt + 86_400;
    assert.deepEqual([(await k.run({ budget: spent() })).error, await paid()], [null, 0], "a day is left: they wait");
    w.setTime(until - 600);
    // The day's Tournaments nobody opened wait for the cap and fail the run, but not Tournament 1.
    assert.doesNotMatch((await k.run({ budget: spent() })).error ?? "", /Tournament\(s\) 1\b/);
    assert.equal(await paid(), total, "ten minutes are left");
    await expire();
    await k.run();
    assert.ok(!k.alerts.includes("Tournament 1: unpaid small prizes go to the Rollover"));
  });

  it("pays a refused small prize once its winner's USDO account is theirs again", async () => {
    const { w, k, plan, gone, unpaid, total, giveAway, giveBack, paid } = await smallPrizesDue();
    giveAway();
    await k.run();
    assert.equal(await paid(), total - unpaid);
    giveBack();
    await k.run();
    assert.equal(await paid(), total);
    assert.equal(w.usdo(gone.wallet.publicKey), BigInt(unpaid) * plan.smallPrize);
  });

  it("pays each small prize once when the keeper dies while they go out one by one", async () => {
    const { k, unpaid, total, giveAway, paid } = await smallPrizesDue();
    giveAway();
    await k.run({ crashAfter: 1 });
    assert.equal(await paid(), 0, "the first run only resolved the big prizes");
    const r = await k.run({ crashAfter: 1 });
    assert.equal(r.crashed, true);
    const before = await paid();
    assert.ok(before > 0 && before < total - unpaid, `died after ${before} of ${total - unpaid}`);
    await k.run();
    assert.equal(await paid(), total - unpaid);
  });

  it("takes a Tournament from open to closed, the same after a restart in sealing and in the payouts", async () => {
    const w = CoreSvm.create();
    const { rpc } = await testDb();
    const k = harness(w, rpc);
    const relayer = Keypair.generate().publicKey;

    // Open: the run opens Tournament 1 (it starts now).
    await k.run();
    const t1 = await tournament(w, 1n);
    assert.equal(t1.stage, "running");

    // The worked example's shape: four named Players and a crowd, 10,000,000 TXP over 34 records, a 170,000 USDO Pool.
    const [ana, ben, cy, dee] = [w.player(), w.player(), w.player(), w.player()];
    const crowd: Player[] = Array.from({ length: 30 }, () => w.player());
    const txp = [
      { account: ana.account, txp: 5_000_000n },
      { account: ben.account, txp: 3_000_000n },
      { account: cy.account, txp: 1_500_000n },
      { account: dee.account, txp: 410_000n },
      ...crowd.map((p) => ({ account: p.account, txp: 3_000n })),
    ];
    await w.credit(1n, txp, 170_000n * USDO, relayer);
    const relayerRent = w.records(1n).reduce((a, r) => a + w.lamports(r), 0n) + (await readShards(w.reader(), 1n)).reduce((a, s) => a + (s ? w.lamports(s.address) : 0n), 0n);

    // Before the seal grace ends nothing happens to Tournament 1 (Tournament 2 opens: 1 has stopped selling).
    w.setTime(t1.end + 30);
    assert.equal((await k.run()).sent, 1);
    assert.equal((await tournament(w, 1n)).stage, "running");

    // Sealing: the keeper dies after the first batch landed; the next run seals the rest and finishes.
    w.setTime(t1.end + SHORT.sealGraceSecs);
    assert.equal((await k.run({ crashAfter: 1 })).crashed, true, "the first seal batch landed");
    assert.equal((await tournament(w, 1n)).stage, "running");
    await k.run();
    const sealed = await tournament(w, 1n);
    assert.equal(sealed.stage, "sealed");
    assert.equal(sealed.totalTxp, 10_000_000n);
    assert.equal((await tournament(w, 2n)).stage, "running", "Tournament 2 opened when 1 ended");

    // Review: the admin excludes Dee; the draw waits for review to end.
    w.send([excludeIx(1n, w.admin.publicKey, dee.account)], w.admin);
    await k.run();
    assert.equal((await tournament(w, 1n)).stage, "sealed");

    // The draw: request_draw alone, then MagicBlock in window 0, then the keeper waits for the answer.
    w.setTime(sealed.sealedAt + SHORT.reviewSecs);
    await k.run();
    const drawing = await tournament(w, 1n);
    assert.equal(drawing.stage, "drawing");
    assert.deepEqual([drawing.req.asked, drawing.req.window, drawing.req.pending], ["magicblock", 0n, true]);
    assert.equal(drawing.frozen, 170_000n * USDO);
    assert.equal((await k.run()).sent, 0, "a second run in the same window sends nothing");

    // MagicBlock answers.
    const randomness = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
    w.send([drawCallbackIx(1n, 0n, randomness)], w.admin);
    const drawn0 = await tournament(w, 1n);
    assert.equal(drawn0.stage, "drawn");

    // Resolve and pay: the keeper dies mid-way through the 3,400 small prizes, then finishes.
    const rolloverBefore = w.rollover();
    const r1 = await k.run({ crashAfter: 40 });
    assert.equal(r1.crashed, true);
    const mid = await tournament(w, 1n);
    assert.equal(mid.bigResolved, 11);
    const paidMid = Array.from({ length: 3_400 }, (_, i) => smallIsDone(mid, i)).filter(Boolean).length;
    assert.ok(paidMid > 0 && paidMid < 3_400, `${paidMid} paid before the crash`);
    await k.run();
    const drawn = await tournament(w, 1n);
    assert.equal(Array.from({ length: 3_400 }, (_, i) => smallIsDone(drawn, i)).filter(Boolean).length, 3_400);

    // Every prize went where the published rule sends it.
    const records = w.records(1n).map((key) => decodeTxpRecord(key, w.info(key)!.data));
    const expected = await recomputeDraw({ programId, n: 1n, randomness, totalTxp: drawn.totalTxp, plan: drawn.plan }, records.map((r) => ({ address: r.address.toBase58(), account: r.account.toBase58(), txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded })));
    const owed = new Map<string, bigint>();
    let toRollover = 0n;
    for (const p of expected) {
      if (p.kind === "small") {
        if (p.to === "winner") owed.set(p.record!.account, (owed.get(p.record!.account) ?? 0n) + p.amount);
        else toRollover += p.amount;
      } else {
        const i = p.arg;
        assert.equal(bigFlag(drawn.bigToRollover, i), p.to === "rollover", `big prize ${i}`);
        if (p.to === "winner") assert.equal(drawn.bigWinners[i]?.toBase58(), p.record!.account);
      }
    }
    for (const p of [ana, ben, cy, dee, ...crowd]) assert.equal(w.usdo(p.wallet.publicKey), owed.get(p.account.toBase58()) ?? 0n, `USDO of ${p.account.toBase58()}`);
    assert.equal(w.usdo(dee.wallet.publicKey), 0n, "the excluded Account is paid nothing");
    assert.equal(w.rollover() - rolloverBefore, toRollover, "an excluded record's small prizes went to the Rollover");

    // Inside the claim window the big prizes wait for their winners: nothing more to send.
    assert.equal((await k.run()).sent, 0);

    // A big-prize winner claims through the server's co-sign check (server/kyc/cosign.ts); the same person through
    // another winning Account is refused on chain by the nullifier.
    const kycDeps: CosignDeps = { kyc: w.kyc, provider: { name: "test" }, nullifierSecret: new Uint8Array(32).fill(3), store: new MemoryKycStore(), confirmNetwork: async () => undefined, kycBalance: async () => Number(w.lamports(w.kyc.publicKey)), now: () => w.now };
    const byAccount = new Map([ana, ben, cy, dee, ...crowd].map((p) => [p.account.toBase58(), p]));
    const winners = [...new Set(drawn.bigWinners.filter((a): a is PublicKey => a !== null).map((a) => a.toBase58()))].map((a) => byAccount.get(a)!);
    assert.ok(winners.length >= 2, "two Accounts won big prizes");
    for (const [i, p] of winners.slice(0, 2).entries()) {
      await kycDeps.store.putSession(`s${i}`, p.wallet.publicKey.toBase58(), "test");
      await kycDeps.store.result(`s${i}`, "verified", "one-person", null);
    }
    const claim = async (p: Player) => {
      const prize = drawn.bigWinners.findIndex((a) => a?.equals(p.account));
      const prep = await prepareClaim(kycDeps, p.wallet.publicKey.toBase58(), 1n);
      const ixs = claimBigIxs({ n: 1n, prize, wallet: p.wallet.publicKey, kyc: w.kyc.publicKey, payer: p.wallet.publicKey, nullifier: Buffer.from(prep.nullifier, "hex"), expiry: prep.expiry, usdoMint: usdoMintPda() });
      const unsigned = compileTx(p.wallet.publicKey, w.blockhash(), ixs, { units: 200_000 });
      const { tx } = await cosignClaim(kycDeps, Buffer.from(unsigned.serialize()).toString("base64"));
      const signed = VersionedTransaction.deserialize(Buffer.from(tx, "base64"));
      signed.sign([p.wallet]);
      w.sendSigned(signed);
      return prize === 0 ? drawn.plan.grand : drawn.plan.bigEach;
    };
    const before = w.usdo(winners[0].wallet.publicKey);
    const bigPaid = await claim(winners[0]);
    assert.equal(w.usdo(winners[0].wallet.publicKey) - before, bigPaid);
    await assert.rejects(claim(winners[1]), /already in use/);

    // After the claim window: roll over, close the Tournament, then its records and shards (rent back to the relayer).
    const relayerBefore = w.lamports(relayer);
    w.setTime(drawn.drawnAt + SHORT.claimSecs);
    await k.run();
    const closed = await tournament(w, 1n);
    assert.equal(closed.stage, "closed");
    assert.equal(w.info(poolPda(1n)), null, "the Pool is closed");
    assert.equal(w.records(1n).length, 0, "every TXP record is closed");
    for (let s = 0; s < 16; s++) assert.equal(w.info(shardPda(1n, s)), null, `shard ${s} is closed`);
    assert.equal(w.lamports(relayer) - relayerBefore, relayerRent, "the records' and shards' rent went back to who paid it");
    const paidOut = [...owed.values()].reduce((a, b) => a + b, 0n);
    assert.equal(w.rollover() - rolloverBefore + paidOut + bigPaid, 170_000n * USDO - drawn0.plan.remainder, "every promised USDO was paid to a winner or rolled over");
    assert.ok(w.info(rolloverPda()));

    // Nothing is left to do for Tournament 1.
    assert.equal((await k.run()).sent, 0);

    // The history: every event of Tournament 1, each prize once by transaction and instruction position, and the sealed
    // records kept before they were closed, so "check the draw" still recomputes the same winners from them.
    assert.equal((await tournamentScan(rpc, 1n)).done, true);
    const events = await tournamentEvents(rpc, 1n);
    assert.deepEqual(closed.recordsDigest, sealed.recordsDigest);
    assert.equal(events.find((e) => e.name === "TournamentSealed")?.payload.records_digest, Buffer.from(sealed.recordsDigest).toString("hex"));
    const count = (name: string) => events.filter((e) => e.name === name).length;
    assert.deepEqual(
      ["TournamentOpened", "TournamentSealed", "RecordExcluded", "DrawRequested", "DrawAsked", "TournamentDrawn", "BigPrizeResolved", "BigPrizeClaimed", "SmallPrizePaid", "TournamentRolledOver"].map(count),
      // roll_over, then close_tournament for anything that reached the Pool after it.
      [1, 1, 1, 1, 1, 1, 11, 1, 3_400, 2],
    );
    assert.equal(new Set(events.map((e) => `${e.signature}:${e.ix}:${e.seq}`)).size, events.length);
    const paidEvents = events.filter((e) => e.name === "SmallPrizePaid");
    assert.deepEqual(new Set(paidEvents.map((e) => Number(e.payload.prize))).size, 3_400);
    for (const e of paidEvents.filter((e) => !e.payload.to_rollover)) assert.ok(owed.has(String(e.payload.account)));
    const kept = await keptRecords(rpc, 1n);
    assert.equal(kept.length, 34);
    const again = await recomputeDraw({ programId, n: 1n, randomness: closed.randomness, totalTxp: closed.totalTxp, plan: closed.plan }, kept.map((r) => ({ address: r.record, account: r.account, txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded })));
    assert.deepEqual(again, expected);
  });

  it("pays a big prize claimed through Didit's check, never to an unproven or revoked winner, and rolls over one person's second big prize", async () => {
    const w = CoreSvm.create();
    const k = harness(w);
    await k.run();
    const t1 = await tournament(w, 1n);
    const players = Array.from({ length: 5 }, () => w.player());
    const POOL = 19_000n * USDO;
    await w.credit(1n, players.map((p) => ({ account: p.account, txp: 200_000n })), POOL, w.admin.publicKey);
    w.setTime(t1.end + SHORT.sealGraceSecs);
    await k.run();
    w.setTime((await tournament(w, 1n)).sealedAt + SHORT.reviewSecs);
    await k.run();
    w.send([drawCallbackIx(1n, 0n, new Uint8Array(32).map((_, i) => (i * 11 + 5) & 0xff))], w.admin);
    const rolloverBefore = w.rollover();
    await k.run();
    const drawn = await tournament(w, 1n);
    const smallPaid = players.reduce((a, p) => a + w.usdo(p.wallet.publicKey), 0n);

    // Four Accounts won big prizes. Ana won through two of her wallets; Ben and Cy through one each.
    const prizeOf = new Map<string, number>();
    drawn.bigWinners.forEach((a, i) => a && !prizeOf.has(a.toBase58()) && prizeOf.set(a.toBase58(), i));
    const winners = players.filter((p) => prizeOf.has(p.account.toBase58()));
    assert.ok(winners.length >= 4, `${winners.length} Accounts won big prizes`);
    const [ana1, ana2, ben, cy] = winners;
    const amount = (p: Player) => (prizeOf.get(p.account.toBase58()) === 0 ? drawn.plan.grand : drawn.plan.bigEach);

    // The server runs Didit's sandbox check: Didit holds each session's decision; its signed callback names the session.
    const SECRET = "didit-destination-secret";
    const store = new MemoryKycStore();
    const decisions = new Map<string, { status: string; id_verifications?: unknown[] }>();
    let sessions = 0;
    let clock = w.now * 1000;
    const didit = diditKycProvider({
      apiKey: "sandbox-key",
      workflowId: "kyc-workflow",
      webhookSecret: SECRET,
      personSecret: () => new Uint8Array(32).fill(5),
      environment: "sandbox",
      clock: () => (clock += 1),
      fetch: (async (url: string) => {
        const id = /\/session\/([^/]+)\/decision\/$/.exec(url)?.[1];
        return id ? Response.json({ session_id: id, ...decisions.get(id) }) : Response.json({ session_id: `didit-session-${++sessions}`, url: "https://verify.didit.me/s" }, { status: 201 });
      }) as typeof fetch,
    });
    const kycDeps: CosignDeps = { kyc: w.kyc, provider: didit, nullifierSecret: new Uint8Array(32).fill(3), store, confirmNetwork: async () => undefined, kycBalance: async () => 0, now: () => w.now };
    const start = async (p: Player) => {
      const { session } = await didit.start({ wallet: p.wallet.publicKey.toBase58(), returnUrl: "https://app.test/tournament/claim" });
      await store.putSession(session, p.wallet.publicKey.toBase58(), didit.name);
      return session;
    };
    const callback = (session: string, secret = SECRET) => {
      const body = JSON.stringify({ webhook_type: "status.updated", timestamp: w.now, environment: "sandbox", session_id: session, status: "Approved" });
      return receiveKycWebhook({ provider: didit, store }, new Headers({ "x-signature": createHmac("sha256", secret).update(body).digest("hex") }), body);
    };
    /** Didit decides the session (with this passport when approved), then calls back. */
    const notify = (session: string, status: string, passport?: string) => {
      decisions.set(session, { status, id_verifications: passport ? [{ document_type: "Passport", issuing_state: "ARG", document_number: passport, first_name: "Sandbox", last_name: "Person" }] : [] });
      return callback(session);
    };
    const claim = async (p: Player) => {
      const prep = await prepareClaim(kycDeps, p.wallet.publicKey.toBase58(), 1n);
      const ixs = claimBigIxs({ n: 1n, prize: prizeOf.get(p.account.toBase58())!, wallet: p.wallet.publicKey, kyc: w.kyc.publicKey, payer: p.wallet.publicKey, nullifier: Buffer.from(prep.nullifier, "hex"), expiry: prep.expiry, usdoMint: usdoMintPda() });
      const { tx } = await cosignClaim(kycDeps, Buffer.from(compileTx(p.wallet.publicKey, w.blockhash(), ixs, { units: 200_000 }).serialize()).toString("base64"));
      const signed = VersionedTransaction.deserialize(Buffer.from(tx, "base64"));
      signed.sign([p.wallet]);
      sent.push(signed.serialize());
      w.sendSigned(signed);
    };
    const sent: Uint8Array[] = [];
    const logged: string[] = [];
    const log = { log: console.log, warn: console.warn, error: console.error };
    for (const m of ["log", "warn", "error"] as const) console[m] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    try {
      // A callback forged without the secret verifies nobody; Ben cannot claim.
      const benFirst = await start(ben);
      decisions.set(benFirst, { status: "Approved", id_verifications: [{ issuing_state: "ARG", document_number: "BEN000001" }] });
      await assert.rejects(callback(benFirst, "guessed-secret"), { code: "unauthorized" });
      decisions.delete(benFirst);
      await assert.rejects(claim(ben), { code: "not-verified" });

      // Ben passes; Didit then revokes the check before he claims, so the server signs nothing, and Didit repeating its
      // callbacks (an "Approved" one included) changes nothing. A fresh check passes and he is paid once.
      await notify(benFirst, "Approved", "BEN000001");
      await notify(benFirst, "Declined");
      await callback(benFirst);
      await callback(benFirst);
      await assert.rejects(claim(ben), { code: "not-verified" });
      await notify(await start(ben), "Approved", "BEN000001");
      const benBefore = w.usdo(ben.wallet.publicKey);
      await claim(ben);
      assert.equal(w.usdo(ben.wallet.publicKey) - benBefore, amount(ben), "one USDO credit of Ben's prize");

      // Ana verifies both wallets with the same passport: the first claim is paid, the second refused on chain.
      await notify(await start(ana1), "Approved", "ANA000001");
      await notify(await start(ana2), "Approved", "ana-000 001");
      const [ana1Before, ana2Before] = [w.usdo(ana1.wallet.publicKey), w.usdo(ana2.wallet.publicKey)];
      await claim(ana1);
      assert.equal(w.usdo(ana1.wallet.publicKey) - ana1Before, amount(ana1));
      await assert.rejects(claim(ana2), /already in use/);
      assert.equal(w.usdo(ana2.wallet.publicKey), ana2Before);

      // Cy passes but comes back after the claim window: the claim is refused on chain.
      await notify(await start(cy), "Approved", "CY0000001");
      w.setTime(drawn.drawnAt + SHORT.claimSecs);
      await assert.rejects(claim(cy), /ClaimWindowClosed/);
    } finally {
      Object.assign(console, log);
    }

    // At the deadline the keeper rolls over every unclaimed prize, Ana's second and Cy's included.
    await k.run();
    assert.equal((await tournament(w, 1n)).stage, "closed");
    const bigPaid = amount(ben) + amount(ana1);
    assert.equal(w.rollover() - rolloverBefore + smallPaid + bigPaid, POOL - drawn.plan.remainder, "every promised USDO was paid to a winner or rolled over");

    // No document detail reached the chain or the logs.
    const leaks = ["BEN000001", "ANA000001", "CY0000001", "Sandbox", "Person"];
    for (const tx of sent) for (const l of leaks) assert.ok(!Buffer.from(tx).includes(l), `a claim transaction holds ${l}`);
    for (const line of logged) for (const l of leaks) assert.ok(!line.includes(l), `a log line holds ${l}`);
  });

  it("closes no TXP record without a history to keep them", async () => {
    const w = CoreSvm.create();
    const k = harness(w);
    await k.run();
    const t1 = await tournament(w, 1n);
    const ana = w.player();
    await w.credit(1n, [{ account: ana.account, txp: 1_000n }], 10n * USDO, w.admin.publicKey);
    w.setTime(t1.end + SHORT.sealGraceSecs);
    await k.run();
    w.setTime((await tournament(w, 1n)).sealedAt + SHORT.reviewSecs);
    await k.run();
    w.send([drawCallbackIx(1n, 0n, new Uint8Array(32).fill(1))], w.admin);
    await k.run();
    w.setTime((await tournament(w, 1n)).drawnAt + SHORT.claimSecs);
    await k.run();
    assert.equal((await tournament(w, 1n)).stage, "closed");
    assert.equal(w.records(1n).length, 1, "the record waits");
  });

  it("keeps no copy of the records that misses one; the records close only after a whole copy", async () => {
    const w = CoreSvm.create();
    const { rpc } = await testDb();
    const k = harness(w, rpc);
    await k.run();
    const t1 = await tournament(w, 1n);
    const [ana, ben] = [w.player(), w.player()];
    await w.credit(1n, [{ account: ana.account, txp: 1_000n }, { account: ben.account, txp: 500n }], 10n * USDO, w.admin.publicKey);
    w.setTime(t1.end + SHORT.sealGraceSecs);
    await k.run();
    w.setTime((await tournament(w, 1n)).sealedAt + SHORT.reviewSecs);
    await k.run();
    w.send([drawCallbackIx(1n, 0n, new Uint8Array(32).fill(1))], w.admin);
    // A read that misses a record (an RPC page lost) keeps nothing.
    await k.run({ missRecord: true });
    assert.equal((await tournamentScan(rpc, 1n)).records, null, "a copy short of a record is not kept");
    await k.run({ changeAccount: true });
    assert.equal((await tournamentScan(rpc, 1n)).records, null, "a whole line with a different owner is not kept");
    await k.run();
    assert.equal((await tournamentScan(rpc, 1n)).records, 2);
    w.setTime((await tournament(w, 1n)).drawnAt + SHORT.claimSecs);
    await k.run();
    assert.equal((await tournament(w, 1n)).stage, "closed");
    assert.equal(w.records(1n).length, 0);
  });

  it("rolls a Tournament with no TXP straight over and closes it", async () => {
    const w = CoreSvm.create();
    const k = harness(w);
    await k.run();
    const t1 = await tournament(w, 1n);
    await w.credit(1n, [], 25n * USDO, w.admin.publicKey);
    w.setTime(t1.end + SHORT.sealGraceSecs);
    await k.run();
    w.setTime((await tournament(w, 1n)).sealedAt + SHORT.reviewSecs);
    await k.run();
    assert.equal((await tournament(w, 1n)).stage, "closed");
    assert.equal(w.rollover(), 25n * USDO);
  });
});

/** A Tournament with the ORAO backup, drawing from `draw_from`; the keeper has asked MagicBlock in window 0. */
async function drawingWithBackup() {
  const w = CoreSvm.create({ backupOrao: true });
  const k = harness(w);
  await k.run();
  const t1 = await tournament(w, 1n);
  assert.equal(t1.backup, true);
  const ana = w.player();
  await w.credit(1n, [{ account: ana.account, txp: 1_000n }], 10n * USDO, w.admin.publicKey);
  w.setTime(t1.end + SHORT.sealGraceSecs);
  await k.run();
  w.setTime((await tournament(w, 1n)).sealedAt + SHORT.reviewSecs);
  await k.run();
  const t = await tournament(w, 1n);
  assert.deepEqual([t.stage, t.req.asked, t.req.window], ["drawing", "magicblock", 0n]);
  return { w, k, drawFrom: t.drawFrom };
}

describe("the draw step with the ORAO backup", { skip: coreBuilt() ? false : "needs target/deploy/tesoro_core.so (or TESORO_CORE_SO)" }, () => {
  it("a draw ask that is not sent raises an alert, and the next run asks, whatever the keeper spent", async () => {
    const { w, k, drawFrom } = await drawingWithBackup();
    w.setTime(drawFrom + 150 + 5);
    assert.equal((await k.run({ offline: true })).sent, 0);
    assert.match((await k.run({ offline: true })).error ?? "", /Tournament\(s\) 1 failed/, "alerted, and still failed");
    assert.deepEqual(k.alerts, ["Tournament 1: a draw ask failed"]);
    assert.equal((await tournament(w, 1n)).req.window, 0n);
    // The players are owed the draw: it goes out with nothing left under the hourly cap.
    assert.equal((await k.run({ budget: new Budget(0) })).error, null);
    assert.deepEqual([(await tournament(w, 1n)).req.window, k.alerts.length], [1n, 1]);
  });

  it("in ORAO's window commits the seed and asks ORAO, then consumes its answer", async () => {
    const { w, k, drawFrom } = await drawingWithBackup();
    w.setTime(drawFrom + 3_600 + 5);
    await k.run();
    const asked = await tournament(w, 1n);
    assert.deepEqual([asked.req.asked, asked.req.window, asked.req.pending], ["orao", 24n, true]);
    const request: PublicKey = asked.req.oraoRequest;
    if (realOrao()) assert.equal(w.info(request)?.owner.toBase58(), ORAO_PROGRAM_ID.toBase58(), "ORAO's request exists");
    assert.equal((await k.run()).sent, 0, "nothing while ORAO has not answered");

    // ORAO answers (written where ORAO writes it); the next run draws from it.
    const answer = new Uint8Array(64).map((_, i) => (i * 13 + 1) & 0xff);
    w.set(request, { data: oraoFulfilledData(asked.req.oraoSeed, answer), owner: ORAO_PROGRAM_ID });
    await k.run();
    const drawn = await tournament(w, 1n);
    assert.equal(drawn.stage, "drawn");
    assert.deepEqual(drawn.randomness, await oraoRandomness(answer));
  });

  it("an ORAO answer left unconsumed is drawn from before any MagicBlock ask in the next window", async () => {
    const { w, k, drawFrom } = await drawingWithBackup();
    w.setTime(drawFrom + 3_600 + 5);
    await k.run();
    const asked = await tournament(w, 1n);
    const answer = new Uint8Array(64).fill(9);
    w.set(asked.req.oraoRequest, { data: oraoFulfilledData(asked.req.oraoSeed, answer), owner: ORAO_PROGRAM_ID });
    w.setTime(drawFrom + 3_600 + 600 + 5);
    await k.run();
    const drawn = await tournament(w, 1n);
    assert.equal(drawn.stage, "drawn");
    assert.deepEqual(drawn.randomness, await oraoRandomness(answer));
  });

  it(
    "a failing ORAO ask is not repeated in its window, raises an alert, and window 25's MagicBlock ask goes ahead",
    { skip: realOrao() ? false : "needs ORAO_SO and ORAO_NETWORK_STATE_BIN (ORAO's devnet build) for a real FeeTooHigh" },
    async () => {
      const { w, k, drawFrom } = await drawingWithBackup();
      const tight: DrawLimits = { ...LIMITS, oraoMaxLamports: 1_000_000n };
      const memo = fileAskMemo(join(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "asks-")), "asks.json"));

      // Window 24: the seed is committed, ORAO's request costs more than the keeper signs: FeeTooHigh, one alert.
      w.setTime(drawFrom + 3_600 + 5);
      await k.run({ memo, limits: tight });
      const t24 = await tournament(w, 1n);
      assert.deepEqual([t24.req.asked, t24.req.window, t24.req.pending], ["orao", 24n, true]);
      assert.equal(w.info(t24.req.oraoRequest), null, "ORAO's request account was never created");
      assert.equal(k.alerts.length, 1);

      // A restart later in window 24 remembers the try: no repeat, no new alert.
      w.setTime(drawFrom + 3_600 + 300);
      const later = await k.run({ memo, limits: tight });
      assert.equal(later.sent, 0);
      assert.match(later.error ?? "", /Tournament\(s\) 1 failed/, "the window's ask failed, so the run fails until a later one works");
      assert.equal(k.alerts.length, 1);

      // A restart that lost its memory tries once more and fails the same way (repeated fee-cap failure).
      await k.run({ memo: memoryAskMemo(), limits: tight });
      assert.equal(k.alerts.length, 2);
      assert.equal((await tournament(w, 1n)).req.window, 24n);

      // Window 25 is MagicBlock's: the keeper asks it, naming the empty ORAO candidate; no late ask_orao.
      w.setTime(drawFrom + 3_600 + 600 + 5);
      assert.equal((await k.run({ memo, limits: tight })).error, null);
      const t25 = await tournament(w, 1n);
      assert.deepEqual([t25.req.asked, t25.req.window, t25.req.pending], ["magicblock", 25n, true]);
      assert.equal(k.alerts.length, 2);

      w.send([drawCallbackIx(1n, 25n, new Uint8Array(32).fill(4))], w.admin);
      assert.equal((await tournament(w, 1n)).stage, "drawn");
    },
  );
});
