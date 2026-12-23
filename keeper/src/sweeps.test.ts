import { gameRecordOf, pairAddress, receiptAddress, CORE_ID } from "./kit.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { Budget, type Ctx } from "./act.ts";
import { clearRaised, raisedConditions } from "./alerts.ts";
import { accountBytes, chainOf, ixNameOf } from "./fixtures.ts";
import { programDataOf } from "./kit.ts";
import { loadIdl } from "./runtime.ts";
import { PAIR_WINDOW_SECS, RECEIPT_KEEP_SECS } from "./reclaim.ts";
import { deploySlotOf, listingJob, sweepJob, type SweepDeps } from "./sweeps.ts";
import type { Info } from "./reader.ts";

const core = new anchor.Program(loadIdl("tesoro_core"), new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(Keypair.generate()), {}));
const k = () => Keypair.generate().publicKey;
const NOW = 1_800_000_000;

describe("the deploy slot", () => {
  it("is read from a ProgramData account", () => {
    const b = Buffer.alloc(45);
    b.writeUInt32LE(3, 0);
    b.writeBigUInt64LE(777n, 4);
    assert.equal(deploySlotOf(b), 777n);
  });
});

describe("the sweep and listing jobs", () => {
  const payer = Keypair.generate();
  function run(accounts: Map<string, Buffer>, lists: Record<string, { pubkey: PublicKey; data: Buffer }[]>, simulateWith: string | null = null) {
    const sent: string[] = [];
    const d: SweepDeps = {
      list: async (name) => lists[name] ?? [],
      read: { async many(keys) { return keys.map((x) => (accounts.has(x.toBase58()) ? ({ data: accounts.get(x.toBase58())! } as Info) : null)); } },
      send: async (ixs) => (sent.push(ixs.map((i) => ixNameOf(core, i)).join("+")), "sig"),
      simulate: async () => simulateWith,
    };
    const ctx = { core: chainOf(core, accounts), conn: { getBalance: async () => 1e9 }, payer, now: NOW, settings: { dryRun: false }, budget: new Budget(1e15) } as unknown as Ctx;
    return { d, ctx, sent };
  }

  it("closes old receipts in groups and expired pair records found by a scan alone", async () => {
    const receipt = async (at: number, matchKey = k()) => ({ pubkey: receiptAddress(matchKey), data: await accountBytes(core, "SettlementReceipt", { matchKey, payer: k(), receipt: { at: new anchor.BN(at) } }) });
    const pair = async (windowStart: number, opener = k(), joiner = k()) => ({ pubkey: pairAddress(opener, joiner), data: await accountBytes(core, "PairState", { payer: k(), windowStart: new anchor.BN(windowStart), opener, joiner }) });
    const w = run(new Map(), {
      SettlementReceipt: [await receipt(NOW - RECEIPT_KEEP_SECS - 1), await receipt(NOW - 10), await receipt(NOW - RECEIPT_KEEP_SECS - 5)],
      PairState: [await pair(NOW - PAIR_WINDOW_SECS - 1), await pair(NOW - 10), await pair(NOW - PAIR_WINDOW_SECS - 9)],
    });
    await sweepJob(w.ctx, w.d);
    assert.deepEqual(w.sent, ["closeReceipt+closeReceipt", "closePair+closePair"]);
  });

  const gameRecord = async (game: PublicKey, over: object = {}) => ({ pubkey: gameRecordOf(game), data: await accountBytes(core, "GameRecord", { game, listedUntil: new anchor.BN(NOW + 1000), approvedSlot: new anchor.BN(50), listingEpoch: 1, ...over }) });
  const programData = (game: PublicKey, slot: bigint) => {
    const b = Buffer.alloc(45);
    b.writeUInt32LE(3, 0);
    b.writeBigUInt64LE(slot, 4);
    return new Map([[programDataOf(game).toBase58(), b]]);
  };
  /** The chain after `refresh_listing` landed: the record the job reads back. */
  const after = (accounts: Map<string, Buffer>, record: { pubkey: PublicKey; data: Buffer }) => new Map([...accounts, [record.pubkey.toBase58(), record.data]]);

  it("refreshes the record of a Game whose program was only extended, alone in its transaction", async () => {
    const game = k();
    const record = await gameRecord(game);
    const [legacy] = PublicKey.findProgramAddressSync([Buffer.from("game"), game.toBuffer()], CORE_ID);
    const w = run(after(programData(game, 60n), await gameRecord(game, { approvedSlot: new anchor.BN(60) })), { GameRecord: [record, { ...record, pubkey: legacy }] });
    assert.equal(await listingJob(w.ctx, w.d), 1);
    assert.deepEqual(w.sent, ["refreshListing"]);
    assert.equal(raisedConditions().filter((c) => c.key === `listing:${game.toBase58()}`).length, 0);
  });

  it("does nothing when the record is current, and records an upgrade and alerts (once, until cleared) when the code changed", async () => {
    const game = k();
    const current = run(programData(game, 50n), { GameRecord: [await gameRecord(game)] });
    await listingJob(current.ctx, current.d);
    assert.deepEqual(current.sent, []);
    const upgraded = await gameRecord(game, { approvedSlot: new anchor.BN(60), listingEpoch: 2, listedUntil: new anchor.BN(0) });
    const changed = run(after(programData(game, 60n), upgraded), { GameRecord: [await gameRecord(game)] });
    await listingJob(changed.ctx, changed.d);
    assert.deepEqual(changed.sent, ["refreshListing"], "the new build is recorded: Matches of the old one become refundable");
    assert.equal(raisedConditions().filter((c) => c.key === `listing:${game.toBase58()}`).length, 1);
    // recorded and still unlisted: the alert stays until the admin lists the new build
    const later = run(programData(game, 60n), { GameRecord: [upgraded] });
    await listingJob(later.ctx, later.d);
    assert.deepEqual(later.sent, []);
    assert.equal(raisedConditions().filter((c) => c.key === `listing:${game.toBase58()}`).length, 1);
    const listed = run(programData(game, 60n), { GameRecord: [await gameRecord(game, { approvedSlot: new anchor.BN(60), listingEpoch: 2 })] });
    await listingJob(listed.ctx, listed.d);
    assert.equal(raisedConditions().filter((c) => c.key === `listing:${game.toBase58()}`).length, 0);
  });
});
