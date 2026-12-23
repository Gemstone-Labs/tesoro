import { gameRecordOf, pairAddress, receiptAddress, CORE_ID } from "./kit.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { receiptPda as settledPda } from "../../app/src/lib/chain/core/pdas.ts";
import { Budget, type Ctx } from "./act.ts";
import { accountBytes, chainOf, ixNameOf } from "./fixtures.ts";
import { assignmentClosable, janitor, PARTS, type AssignmentSource, type JanitorDeps } from "./janitor.ts";
import { loadIdl } from "./runtime.ts";
import type { Info } from "./reader.ts";
import { PAIR_RECORD_LEN, PAIR_WINDOW_SECS, RECEIPT_KEEP_SECS } from "./reclaim.ts";

const core = new anchor.Program(loadIdl("tesoro_core"), new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(Keypair.generate()), {}));
const k = () => Keypair.generate().publicKey;
const NOW = 1_800_000_000;

/** A fake chain: accounts by address, listed by type name, and every send recorded. */
function world(over: { lists?: Record<string, { pubkey: PublicKey; data: Buffer }[]>; accounts?: Map<string, Buffer>; simulateWith?: string | null; assignments?: AssignmentSource[]; slots?: Map<string, bigint>} = {}) {
  const accounts = over.accounts ?? new Map<string, Buffer>();
  const lists = over.lists ?? {};
  const sent: string[] = [];
  const slices: Record<string, { offset: number; length: number } | undefined> = {};
  const sizes: Record<string, number | undefined> = {};
  const d: JanitorDeps = {
    list: async (name, opts) => {
      slices[name] = opts?.dataSlice;
      sizes[name] = opts?.dataSize;
      return (lists[name] ?? []).map((r) => (opts?.dataSlice ? { ...r, data: r.data.subarray(opts.dataSlice.offset, opts.dataSlice.offset + opts.dataSlice.length) } : r));
    },
    read: { async many(keys) { return keys.map((x) => (accounts.has(x.toBase58()) ? ({ data: accounts.get(x.toBase58())! } as Info) : null)); } },
    send: async (ixs) => (sent.push(ixs.map((i) => ixNameOf(core, i)).join("+")), "sig"),
    simulate: async () => over.simulateWith ?? null,
    assignments: over.assignments ?? [],
    deploySlots: async (games) => games.map((g) => over.slots?.get(g.toBase58()) ?? null),
  };
  const ctx = { core: chainOf(core, accounts), conn: { getBalance: async () => 1e9 }, payer: Keypair.generate(), now: NOW, settings: { dryRun: false }, budget: new Budget(1e15) } as unknown as Ctx;
  return { d, ctx, sent, slices, sizes };
}

const receipt = async (at: number, matchKey = k()) => ({ pubkey: receiptAddress(matchKey), data: await accountBytes(core, "SettlementReceipt", { matchKey, payer: k(), receipt: { at: new anchor.BN(at) } }) });
const pair = async (windowStart: number, opener = k(), joiner = k()) => ({ pubkey: pairAddress(opener, joiner), data: await accountBytes(core, "PairState", { payer: k(), windowStart: new anchor.BN(windowStart), opener, joiner }) });

describe("the janitor with nothing due", () => {
  it("runs every part, sends nothing and says why each did nothing", async () => {
    const w = world();
    const r = await janitor(w.ctx, w.d);
    assert.deepEqual(r.parts.map((p) => p.name), [...PARTS]);
    assert.deepEqual(w.sent, []);
    assert.ok(r.parts.every((p) => p.actions === 0 && !p.error && p.note));
    assert.deepEqual(r.alerts, []);
  });
});

describe("receipts", () => {
  it("skips a legacy receipt alongside an expired v2 receipt", async () => {
    const current = await receipt(NOW - RECEIPT_KEEP_SECS);
    const w = world({ lists: { SettlementReceipt: [{ ...current, pubkey: k() }, current] } });
    await janitor(w.ctx, w.d, ["receipts"]);
    assert.deepEqual(w.sent, ["closeReceipt"]);
  });

  it("closes receipts older than 14 days in groups and keeps younger ones", async () => {
    const lists = { SettlementReceipt: [await receipt(NOW - RECEIPT_KEEP_SECS - 1), await receipt(NOW - 10), await receipt(NOW - RECEIPT_KEEP_SECS)] };
    const w = world({ lists });
    const r = await janitor(w.ctx, w.d, ["receipts"]);
    assert.deepEqual(w.sent, ["closeReceipt+closeReceipt"]);
    assert.equal(r.parts[0].actions, 1);
  });
});

describe("pair records", () => {
  it("skips an expired legacy PairState before batching six v2 closes", async () => {
    const opener = k(), joiner = k();
    const legacy = await pair(0, opener, joiner);
    legacy.pubkey = PublicKey.findProgramAddressSync([Buffer.from("pair"), opener.toBuffer(), joiner.toBuffer()], CORE_ID)[0];
    const valid = await Promise.all(Array.from({ length: 6 }, () => pair(0)));
    const w = world({ lists: { PairState: [valid[0], legacy, ...valid.slice(1)] } });
    const closed: string[] = [];
    const send = w.d.send;
    w.d.send = (ixs, opts) => {
      closed.push(...ixs.map(ix => ix.keys[1].pubkey.toBase58()));
      return send(ixs, opts);
    };
    await janitor(w.ctx, w.d, ["pairs"]);
    assert.deepEqual(w.sent, [Array(6).fill("closePair").join("+")]);
    assert.deepEqual(closed, valid.map(r => r.pubkey.toBase58()));
  });

  it("finds them by scan alone (current size only) and closes those whose window ended", async () => {
    const ended = await pair(NOW - PAIR_WINDOW_SECS);
    const endedToo = await pair(NOW - PAIR_WINDOW_SECS - 99);
    const open = await pair(NOW - 5);
    const w = world({ lists: { PairState: [ended, endedToo, open] } });
    const r = await janitor(w.ctx, w.d, ["pairs"]);
    assert.deepEqual(w.sent, ["closePair+closePair"]);
    assert.equal(r.parts[0].actions, 1);
    assert.equal(w.slices.PairState, undefined, "both Player keys at the end are needed to verify the address");
    assert.equal(w.sizes.PairState, PAIR_RECORD_LEN, "records from before the upgrade (other size) are not listed");
  });

  it("says so when nothing is due", async () => {
    const w = world({ lists: { PairState: [await pair(NOW - 5)] } });
    assert.match((await janitor(w.ctx, w.d, ["pairs"])).parts[0].note ?? "", /no pair record due/);
    assert.deepEqual(w.sent, []);
  });
});

describe("spent Assignments", () => {
  it("closes an Assignment whose Match has a receipt or is gone, and keeps one whose Match is live", async () => {
    const [settled, gone, live] = [k(), k(), k()];
    const accounts = new Map<string, Buffer>([
      [settled.toBase58(), Buffer.alloc(1)],
      [settledPda(settled).toBase58(), Buffer.alloc(1)],
      [live.toBase58(), Buffer.alloc(1)],
    ]);
    const closed: string[] = [];
    const src: AssignmentSource = { label: "holdem", matches: async () => [settled, gone, live], close: async (m) => (closed.push(m.toBase58()), "sig") };
    const w = world({ accounts, assignments: [src] });
    const r = await janitor(w.ctx, w.d, ["assignments"]);
    assert.deepEqual(closed.sort(), [settled.toBase58(), gone.toBase58()].sort());
    assert.equal(r.parts[0].actions, 2);
  });
});

describe("Listings", () => {
  const gameRecord = async (game: PublicKey, over: object = {}) => ({ pubkey: gameRecordOf(game), data: await accountBytes(core, "GameRecord", { game, listedUntil: new anchor.BN(NOW + 1000), approvedSlot: new anchor.BN(50), listingEpoch: 1, ...over }) });
  const slotOf = (game: PublicKey, slot: bigint) => new Map([[game.toBase58(), slot]]);
  /** The chain after `refresh_listing` landed: the record the part reads back. */
  const after = (record: { pubkey: PublicKey; data: Buffer }) => new Map([[record.pubkey.toBase58(), record.data]]);

  it("refreshes a Listing a stranger's extend broke and raises an alert", async () => {
    const game = k();
    const record = await gameRecord(game);
    const [legacy] = PublicKey.findProgramAddressSync([Buffer.from("game"), game.toBuffer()], CORE_ID);
    const w = world({ lists: { GameRecord: [record, { ...record, pubkey: legacy }] }, slots: slotOf(game, 60n), accounts: after(await gameRecord(game, { approvedSlot: new anchor.BN(60) })) });
    const r = await janitor(w.ctx, w.d, ["listings"]);
    assert.deepEqual(w.sent, ["refreshListing"]);
    assert.equal(r.alerts.length, 1);
    assert.match(r.alerts[0].title, /refreshed/);
  });

  it("does nothing for a current record, and records an upgrade and tells the admin when the code really changed", async () => {
    const game = k();
    const current = world({ lists: { GameRecord: [await gameRecord(game)] }, slots: slotOf(game, 50n) });
    assert.deepEqual((await janitor(current.ctx, current.d, ["listings"])).alerts, []);
    assert.deepEqual(current.sent, []);
    const upgraded = await gameRecord(game, { approvedSlot: new anchor.BN(60), listingEpoch: 2, listedUntil: new anchor.BN(0) });
    const changed = world({ lists: { GameRecord: [await gameRecord(game)] }, slots: slotOf(game, 60n), accounts: after(upgraded) });
    const r = await janitor(changed.ctx, changed.d, ["listings"]);
    assert.deepEqual(changed.sent, ["refreshListing"]);
    assert.match(r.alerts[0].title, /upgraded/);
    assert.match(r.alerts[0].detail, /list_game/);
  });

  it("says so when the refresh does not move the record, and goes on to the next Game", async () => {
    const [stuck, fine] = [k(), k()];
    const w = world({
      lists: { GameRecord: [await gameRecord(stuck), await gameRecord(fine)] },
      slots: new Map([[stuck.toBase58(), 60n], [fine.toBase58(), 70n]]),
      accounts: new Map([...after(await gameRecord(stuck)), ...after(await gameRecord(fine, { approvedSlot: new anchor.BN(70) }))]),
    });
    const r = await janitor(w.ctx, w.d, ["listings"]);
    assert.deepEqual(w.sent, ["refreshListing", "refreshListing"]);
    assert.deepEqual(r.alerts.map((a) => a.key.split(":")[0]), ["build-behind", "listing-refreshed"]);
  });
});

describe("Listings: a record that cannot be read back", () => {
  const gameRecord = async (game: PublicKey, slot: number) => ({ pubkey: gameRecordOf(game), data: await accountBytes(core, "GameRecord", { game, listedUntil: new anchor.BN(NOW + 1000), approvedSlot: new anchor.BN(slot), listingEpoch: 1 }) });

  it("leaves that Game behind for this run and still records the next one", async () => {
    const [first, second] = [k(), k()];
    const refreshed = await gameRecord(second, 70);
    const w = world({
      lists: { GameRecord: [await gameRecord(first, 50), await gameRecord(second, 50)] },
      slots: new Map([[first.toBase58(), 60n], [second.toBase58(), 70n]]),
      accounts: new Map([[refreshed.pubkey.toBase58(), refreshed.data]]),
    });
    const many = w.d.read.many;
    w.d.read.many = async (keys) => {
      if (keys[0].equals(gameRecordOf(first))) throw new Error("rpc down");
      return many(keys);
    };
    const r = await janitor(w.ctx, w.d, ["listings"]);
    assert.equal(r.parts[0].error, undefined);
    assert.deepEqual(w.sent, ["refreshListing", "refreshListing"]);
    assert.deepEqual(r.alerts.map((a) => a.key), [`build-behind:${first.toBase58()}`, `listing-refreshed:${second.toBase58()}`]);
    assert.match(r.alerts[0].detail, /could not be read back/);
  });
});

describe("a failing part", () => {
  it("is reported and the others still run", async () => {
    const w = world({ lists: { SettlementReceipt: [await receipt(NOW - RECEIPT_KEEP_SECS - 1)] } });
    w.d.list = async (name) => {
      if (name === "PairState") throw new Error("rpc down");
      return name === "SettlementReceipt" ? [await receipt(NOW - RECEIPT_KEEP_SECS - 1)] : [];
    };
    const r = await janitor(w.ctx, w.d);
    assert.equal(r.parts.find((p) => p.name === "pairs")?.error, "rpc down");
    assert.equal(r.parts.find((p) => p.name === "receipts")?.actions, 1);
  });
});

describe("the Assignment backstop", () => {
  it("knows what an Assignment may be closed on", () => {
    assert.ok(assignmentClosable(true, true));
    assert.ok(assignmentClosable(false, false));
    assert.ok(!assignmentClosable(true, false));
  });
});
