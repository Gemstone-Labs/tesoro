// Bytes produced by the Games' own Rust code (`keeper_fixtures` tests in each Game program write
// keeper/fixtures/*.json), decoded by the keeper's readers. A layout change in a program fails the Rust test until the
// files are regenerated, and then fails here if the keeper was not updated.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { OUTCOME, PHASE, SLOT, STATUS, decodeAssignment, decodeBook, decodeDuel, decodeTable, canFinalizeTable, slotOf } from "../../app/src/games/trading-duel/chain.ts";
import { OUTCOME as BB_OUTCOME, REASON as BB_REASON, TABLE_PHASE as BB_PHASE, decodeAssignment as decodeBurstAssignment, decodeTable as decodeBurstTable, runLogOf as burstRunLog } from "../../app/src/games/block-puzzle/live-chain.ts";
import { loadIdl } from "./runtime.ts";

const load = (name: string): Record<string, Buffer> => Object.fromEntries(Object.entries(JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")) as Record<string, string>).map(([k, v]) => [k, Buffer.from(v, "hex")]));
const duelFx = load("trading-duel-layouts");
const burstFx = load("block-puzzle-layouts");
const keyOf = (n: number) => {
  const b = Buffer.alloc(32, n);
  b[0] = (n * 3 + 1) & 0xff;
  return new PublicKey(b);
};

// Trading Duel tables, through the same IDL coder the keeper's TradingDuelChain uses.
describe("Trading Duel accounts written by trading_duel", () => {
  const duelCoder = new anchor.Program(loadIdl("trading_duel"), new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(Keypair.generate()), {})).coder.accounts;

  it("a table with its ring, and the Match's turn on it", () => {
    const t = decodeTable(keyOf(1), duelCoder.decode("table", duelFx.table));
    assert.deepEqual([t.generation, t.index, t.epoch, t.phase, t.seatsOpen, t.dirty, t.slot], [1, 3, 7, PHASE.live, true, true, 3]);
    assert.deepEqual([t.startsAt, t.endsAt, t.overAt, t.scores, t.winner], [1000, 1150, 1151, [100, 200], 1]);
    const done = slotOf(t, keyOf(9), 6)!;
    assert.deepEqual([done.state, done.outcome, done.at], [SLOT.done, OUTCOME.win1, 1200]);
    assert.equal(t.ring[3].state, SLOT.reserved);
    const a = decodeAssignment(keyOf(5), duelCoder.decode("assignment", duelFx.assignment));
    assert.deepEqual([a.generation, a.index, a.epoch, a.startDeadline], [1, 3, 7, 1300]);
    const seatKeys = [keyOf(13).toBase58(), keyOf(14).toBase58()];
    assert.deepEqual([t.signers.map((k) => k.toBase58()), a.signers.map((k) => k.toBase58())], [seatKeys, seatKeys]);
    assert.equal(decodeDuel(a, t)?.status, STATUS.live);
    assert.equal(decodeDuel({ ...a, epoch: 6 }, t), null);
  });

  it("base's copy settles a Match with a Done result, or after the table moved past its epoch", () => {
    const t = decodeTable(keyOf(1), duelCoder.decode("table", duelFx.table));
    const a = decodeAssignment(keyOf(5), duelCoder.decode("assignment", duelFx.assignment));
    assert.equal(canFinalizeTable(t, { ...a, tesoroMatch: keyOf(9), epoch: 6 }, 2000), true);
    assert.equal(canFinalizeTable(t, a, 2000), false); // Reserved: still running
    assert.equal(canFinalizeTable(t, { ...a, tesoroMatch: keyOf(8), epoch: 6 }, 1300), false);
    assert.equal(canFinalizeTable(t, { ...a, tesoroMatch: keyOf(8), epoch: 6 }, 1301), true); // table epoch 7 > 6, no slot
  });

  it("a Book and the table config", () => {
    const b = decodeBook(keyOf(60), duelCoder.decode("book", duelFx.book));
    assert.deepEqual([b.seat, b.pickCount, b.picks[2], b.picks[11]], [1, 2, 6, -3]);
    const raw: any = duelCoder.decode("book", duelFx.book);
    assert.deepEqual([raw.signer.toBase58(), raw.tesoroMatch.toBase58(), raw.epoch.toNumber()], [keyOf(14).toBase58(), keyOf(2).toBase58(), 7]);
    const c: any = duelCoder.decode("tableConfig", duelFx.table_config);
    assert.deepEqual([c.generation, c.maxTables], [1, 4]);
  });
});

describe("Block Burst accounts written by block_puzzle", () => {
  const coder = new anchor.Program(loadIdl("block_puzzle"), new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(Keypair.generate()), {})).coder.accounts;
  it("a running table and its Done result with the run log, through the keeper's decoder", () => {
    const t = decodeBurstTable(keyOf(1), coder.decode("table", burstFx.table));
    assert.deepEqual([t.generation, t.index, t.epoch, t.phase, t.startSlot, t.seedReady], [1, 3, 7, BB_PHASE.getReady, 51900, true]);
    const log = burstRunLog(t, keyOf(9), 6)!;
    assert.deepEqual([log.scores, log.counts, log.reason], [[18, 77], [3, 4], BB_REASON.played]);
    assert.equal(t.ring[1].outcome, BB_OUTCOME.win1);
    assert.deepEqual(t.signers.map((k) => k.toBase58()), [keyOf(13).toBase58(), keyOf(14).toBase58()]);
    const asg = decodeBurstAssignment(keyOf(5), coder.decode("assignment", burstFx.assignment));
    assert.deepEqual(asg.signers.map((k) => k.toBase58()), [keyOf(13).toBase58(), keyOf(14).toBase58()]);
    const board: any = coder.decode("board", burstFx.board);
    assert.deepEqual([board.player.toBase58(), board.signer.toBase58()], [keyOf(4).toBase58(), keyOf(14).toBase58()]);
  });
  it("a closed table says why", () => {
    const t = decodeBurstTable(keyOf(1), coder.decode("table", burstFx.closed_table));
    assert.deepEqual([t.phase, t.reason, t.outcome], [BB_PHASE.closed, BB_REASON.absent, BB_OUTCOME.win0]);
  });
});
