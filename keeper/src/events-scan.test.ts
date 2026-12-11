import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import { collectSignatures, pooled, transactionRecords } from "./events-scan.ts";
import { eventTx, scriptedConn } from "./fixtures.ts";

const k = () => Keypair.generate().publicKey;
const [ALICE, BOB, EVE] = [k(), k(), k()];
const T0 = 1_800_000_000;

const won = (n: number, winner: PublicKey, loser: PublicKey, ts: number, extra: { programId?: PublicKey } = {}) => ({
  name: "MatchWon",
  programId: extra.programId,
  body: { opener: winner, n: BigInt(n), game: GAME_IDS.holdem, entry: 5_000_000n, player: winner, loser, private: false, gemas: 0n, txp: 5n, tournament: 7n, asset: 0, opened_at: BigInt(ts - 600), ts: BigInt(ts) },
});

describe("core's events by transaction", () => {
  it("only scans and reads finalized transactions for immutable history", async () => {
    const conn = {
      async getSignaturesForAddress(_address: unknown, _opts: unknown, commitment: unknown) { assert.equal(commitment, "finalized"); return []; },
      async getTransaction(_sig: unknown, opts: { commitment: string }) { assert.equal(opts.commitment, "finalized"); return eventTx({ blockTime: T0, events: [] }); },
    };
    await collectSignatures(conn as any);
    assert.equal((await transactionRecords(conn as any, { signature: "final", blockTime: T0 } as any))?.finalized, true);
  });
  it("refuses a truncated full-history scan even without a Season start bound", async () => {
    const conn = scriptedConn(Array.from({ length: 3 }, (_, i) => ({ signature: `truncated${i}`, tx: eventTx({ blockTime: T0, events: [] }) })));
    await assert.rejects(collectSignatures(conn as any, { pageSize: 1, maxPages: 2 }), /event scan stopped after 2 page/);
  });
  it("reads a MatchWon with its TXP and Tournament, and ignores one that another program wrote (the fake-wins attack)", async () => {
    const real = eventTx({ blockTime: T0, events: [won(1, ALICE, BOB, T0)] });
    const fake = eventTx({ blockTime: T0, events: [won(2, EVE, BOB, T0, { programId: EVE })] });
    const mine = (await transactionRecords(scriptedConn([{ signature: "a", tx: real }]) as any, { signature: "a", blockTime: T0 } as any))!.records;
    assert.deepEqual(mine.map((r) => (r.type === "won" ? [r.winner, r.loser, r.txp, r.tournament] : r.type)), [[ALICE.toBase58(), BOB.toBase58(), 5, 7]]);
    const other = (await transactionRecords(scriptedConn([{ signature: "b", tx: fake }]) as any, { signature: "b", blockTime: T0 } as any))!.records;
    assert.deepEqual(other, []);
  });
});

describe("pooled", () => {
  it("runs at most n at once and keeps the order", async () => {
    let running = 0;
    let peak = 0;
    const out = await pooled([1, 2, 3, 4, 5, 6], 2, async (x) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return x * 2;
    });
    assert.deepEqual(out, [2, 4, 6, 8, 10, 12]);
    assert.equal(peak, 2);
  });
});
