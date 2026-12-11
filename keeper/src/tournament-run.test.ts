import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { Budget } from "./act.ts";
import { missedTournaments, openTournaments, type TournamentDeps } from "./tournament-run.ts";

const NOW = 1_800_000_000;
const DAY = 86_400;
const config = { tournamentSecs: 7 * DAY, sealGraceSecs: DAY, usdoMint: Keypair.generate().publicKey } as never;
const tournament = (n: bigint, end: number) => ({ n, end, sealGraceSecs: DAY }) as never;
const read = (core: { config: unknown; tournament: unknown }) => ({ ...core }) as Awaited<ReturnType<TournamentDeps["read"]>>;

describe("which Tournaments are missed", () => {
  it("none when tesoro_core has no Config", () => {
    assert.deepEqual(missedTournaments(read({ config: null, tournament: null }), NOW), []);
  });
  it("Tournament 1 when none was ever opened", () => {
    assert.deepEqual(missedTournaments(read({ config, tournament: null }), NOW), [1n]);
  });
  it("nothing while the latest still sells", () => {
    assert.deepEqual(missedTournaments(read({ config, tournament: tournament(4n, NOW + 1) }), NOW), []);
  });
  it("the next one once the latest has ended", () => {
    assert.deepEqual(missedTournaments(read({ config, tournament: tournament(4n, NOW) }), NOW), [5n]);
  });
  it("every one that was missed, oldest first", () => {
    assert.deepEqual(missedTournaments(read({ config, tournament: tournament(4n, NOW - 15 * DAY) }), NOW), [5n, 6n, 7n]);
  });
});

describe("opening them", () => {
  const ctx = (dryRun = false) => ({ settings: { dryRun }, budget: new Budget(1e15), conn: { getBalance: async () => 1e9 }, payer: Keypair.generate(), now: NOW }) as never;
  const deps = (core: { config: unknown; tournament: unknown }, sent: number[]): TournamentDeps => ({
    read: async () => read(core),
    send: async (ixs) => (sent.push(ixs.length), "sig"),
  });

  it("sends nothing when no Tournament is due", async () => {
    const sent: number[] = [];
    assert.equal(await openTournaments(ctx(), deps({ config, tournament: tournament(4n, NOW + DAY) }, sent)), 0);
    assert.deepEqual(sent, []);
  });

  it("sends nothing without a Config", async () => {
    const sent: number[] = [];
    assert.equal(await openTournaments(ctx(), deps({ config: null, tournament: null }, sent)), 0);
    assert.deepEqual(sent, []);
  });

  it("opens the missed ones, three to a transaction", async () => {
    const sent: number[] = [];
    // ended 29 days ago: Tournaments 5 to 8 are due
    assert.equal(await openTournaments(ctx(), deps({ config, tournament: tournament(4n, NOW - 22 * DAY) }, sent)), 2);
    assert.deepEqual(sent, [3, 1]);
  });

  it("sends nothing on a dry run", async () => {
    const sent: number[] = [];
    assert.equal(await openTournaments(ctx(true), deps({ config, tournament: tournament(4n, NOW - DAY) }, sent)), 0);
    assert.deepEqual(sent, []);
  });
});
