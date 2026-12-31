import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { BlockBurstChain } from "../../app/src/games/block-puzzle/live-chain.ts";
import { HoldemChain } from "../../app/src/games/holdem/chain.ts";
import { TradingDuelChain } from "../../app/src/games/trading-duel/chain.ts";
import { VanguardChain } from "../../app/src/games/vanguard/chain.ts";
import { openConnection } from "../../app/src/lib/chain/connection.ts";
import { DELEGATION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import { fetchInTime } from "../../app/src/lib/time-limit.ts";
import type { Ctx } from "./act.ts";
import { loadIdl } from "./runtime.ts";
import { ADAPTERS } from "./scheduler-games.ts";
import { gameSettings, newGameState, repairPool, runGame, SLOT_FREE, type GameAdapter, type PoolTable, type SchedMatch, type TableView } from "./scheduler.ts";
import { KEPT_POOL_SECS, repairPools, type RepairedAt } from "./table-pool.ts";

/** The pool repair against a rollup that is not well, through each Game's own adapter and a real connection. */
const servers: Server[] = [];
const listen = (server: Server) => new Promise<string>((r) => (servers.push(server), server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))));
const url = { silent: "", refuses: "", empty: "" };
before(async () => {
  url.silent = await listen(createServer(() => {}));
  url.empty = await listen(
    createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c)).on("end", () => res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: { context: { slot: 1 }, value: null } })));
    }),
  );
  const gone = createServer();
  url.refuses = await listen(gone);
  await new Promise((r) => gone.close(r));
});
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));

const base = new Connection("http://127.0.0.1:9");
const core = loadIdl("tesoro_core");
function ctxOn(rollup: string): Ctx {
  // The app's limit, shortened where nobody answers: that call ends in an error.
  const tee = openConnection(rollup, { fetch: (input, init) => fetchInTime(input as RequestInfo, init as RequestInit, rollup === url.silent ? 100 : 20_000) });
  const on = <T extends object>(chain: T) => Object.assign(chain, { teeConnection: async () => tee });
  return {
    now: 1_800_000_000,
    osigner: { publicKey: Keypair.generate().publicKey },
    conn: { getMultipleAccountsInfo: async (keys: unknown[]) => keys.map(() => ({ owner: DELEGATION_PROGRAM_ID })) },
    duel: on(new TradingDuelChain(loadIdl("trading_duel"), core, { base })),
    holdem: on(new HoldemChain(loadIdl("holdem"), core, { base })),
    burst: on(new BlockBurstChain(loadIdl("block_puzzle"), core, { base })),
    vanguard: on(new VanguardChain(loadIdl("vanguard"), core, { base })),
  } as unknown as Ctx;
}

async function repair(a: (typeof ADAPTERS)[number], rollup: string) {
  const published: PoolTable[][] = [];
  const adapter = { ...a, config: async () => ({ generation: 1, maxTables: 20, operator: Keypair.generate().publicKey }) };
  const error = await repairPool(ctxOn(rollup), adapter, [], async (_a, tables) => void published.push(tables)).then(() => null, (e: Error) => e);
  return { published, error };
}

for (const a of ADAPTERS) {
  describe(`the ${a.label} pool`, () => {
    for (const how of ["silent", "refuses"] as const) {
      it(`is kept, and the repair fails, when the rollup ${how === "silent" ? "never answers" : "refuses the calls"}`, async () => {
        const r = await repair(a, url[how]);
        assert.deepEqual(r.published, []);
        assert.match(String(r.error?.message), /could not be read/);
      });
    }
    it("is emptied when the rollup answers that no table is there", async () => {
      assert.deepEqual(await repair(a, url.empty), { published: [[]], error: null });
    });
  });
}

describe("keeping a pool", () => {
  const T0 = 1_800_000_000;
  const none = PublicKey.default;
  const idle = (index: number): TableView => ({ index, epoch: 3, coarse: "idle", seatsCreated: true, seatsOpen: false, dirty: false, overAt: 0, tesoroMatch: none, ring: [{ state: SLOT_FREE, tesoroMatch: none, epoch: 0, at: 0 }], raw: null });
  const at = (...indexes: number[]) => indexes.map((index) => ({ generation: 1, index, epoch: 3 }));

  /** One Game of `maxTables` idle tables; the rollup does not answer for those `lost` names. */
  function rig(maxTables: number) {
    const w = { lost: (_index: number) => false, reads: 0, published: [] as PoolTable[][], saved: {} as RepairedAt, now: T0 };
    const adapter = {
      ...ADAPTERS[0],
      label: "fake",
      config: async () => ({ generation: 1, maxTables, operator: none }),
      read: async (_c: Ctx, ref: { index: number }) => {
        w.reads++;
        if (w.lost(ref.index)) throw new Error("The request timed out");
        return idle(ref.index);
      },
      assignmentOf: async (): Promise<null> => null,
    } as GameAdapter;
    const ctx = () => ({ ...ctxOn(url.empty), now: w.now, settings: { dryRun: false } }) as unknown as Ctx;
    const publish = async (_a: GameAdapter, tables: PoolTable[]) => void w.published.push(tables);
    const store = { load: () => ({ ...w.saved }), save: (x: RepairedAt) => void (w.saved = { ...x }) };
    const run = (afterSecs: number, a = adapter, matches: SchedMatch[] = []) => ((w.now = T0 + afterSecs), repairPools(ctx(), [a], matches, publish, store));
    return { w, adapter, ctx, publish, run };
  }

  it("one table nobody could look at keeps the whole pool: a list without it would take it out", async () => {
    const { w, run } = rig(3);
    w.lost = (i) => i === 1;
    assert.deepEqual(await run(0), ["fake"]);
    assert.deepEqual(w.published, []);
  });

  it("a read lost once is asked again, and the pool is repaired", async () => {
    const { w, run } = rig(3);
    w.lost = (i) => i === 1 && w.reads <= 3;
    assert.deepEqual(await run(0), []);
    assert.deepEqual(w.published, [at(0, 1, 2)]);
    assert.equal(w.reads, 4);
  });

  it("ends at the limit: the tables that could be read are published, and the run still fails", async () => {
    const { w, run } = rig(3);
    assert.deepEqual(await run(0), []);
    assert.deepEqual(w.published.splice(0), [at(0, 1, 2)]);
    w.lost = (i) => i === 1;
    assert.deepEqual(await run(KEPT_POOL_SECS - 1), ["fake"]);
    assert.deepEqual(w.published, []);
    assert.deepEqual(await run(KEPT_POOL_SECS), ["fake"]);
    assert.deepEqual(w.published.splice(0), [at(0, 2)]);
    w.lost = () => true;
    assert.deepEqual(await run(KEPT_POOL_SECS + 900), ["fake"]);
    assert.deepEqual(w.published.splice(0), [[]]);
    w.lost = () => false;
    assert.deepEqual(await run(KEPT_POOL_SECS + 1800), []);
    assert.deepEqual(w.published.splice(0), [at(0, 1, 2)]);
    w.lost = () => true;
    assert.deepEqual(await run(KEPT_POOL_SECS + 2700), ["fake"]);
    assert.deepEqual(w.published, [], "a good run starts the limit again");
  });

  it("a rollup that answers nothing is asked for one round of tables, not for all fifty", async () => {
    const { w, run } = rig(50);
    w.lost = () => true;
    await run(0);
    assert.equal(w.reads, 8);
  });

  it("an Assignment nobody could look at keeps the pool and fails the run", async () => {
    const { w, adapter, run } = rig(2);
    const match = { address: none, stage: "active", inner: { b: {}, game: adapter.programId.toBytes() } } as unknown as SchedMatch;
    const blind = { ...adapter, assignmentOf: async () => Promise.reject(new Error("rpc down")) };
    assert.deepEqual(await run(0, blind, [match]), ["fake"]);
    assert.deepEqual(w.published, []);
  });

  it("a scheduler pass publishes no pool it could not read either", async () => {
    const { w, adapter, ctx, publish } = rig(2);
    const pass = () => {
      const c = ctx();
      Object.assign(c, { operator: Keypair.generate(), conn: { ...c.conn, getAccountInfo: async (): Promise<null> => null } });
      return runGame(c, { ...adapter, sponsorBalance: async (): Promise<null> => null }, gameSettings("trading-duel", "NONE", {}), [], newGameState(), { publishPool: publish });
    };
    w.lost = (i) => i === 1;
    await pass();
    assert.deepEqual(w.published, []);
    w.lost = () => false;
    await pass();
    assert.deepEqual(w.published, [at(0, 1)]);
  });
});
