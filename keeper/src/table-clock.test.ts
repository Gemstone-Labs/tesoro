import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { DELEGATION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import type { PublicKey } from "@solana/web3.js";
import * as burst from "../../app/src/games/block-puzzle/live-chain.ts";
import { blankTable } from "../../app/src/games/block-puzzle/live-fixtures.ts";
import * as duel from "../../app/src/games/trading-duel/chain.ts";
import { WrongCluster } from "./holdem-reveal.ts";
import { loadIdl } from "./runtime.ts";
import {
  CLOCK_AFTER_SECS,
  CLOCK_CONFIG_TTL_SECS,
  CLOCK_RETRIES_AT_ONCE,
  CLOCK_RUNS_BEFORE_STUCK,
  CLOCK_SENDS_AT_ONCE,
  CLOCK_WORK_SECS,
  CLOCK_OP_SECS,
  burstDue,
  clockHealthy,
  clockRun,
  duelDue,
  emptyClockState,
  realClockGames,
  type ClockGame,
  type ClockRead,
  type ClockState,
  type Due,
} from "./table-clock.ts";

const T0 = 1_900_000_000;
const LATE = CLOCK_AFTER_SECS + 1;

describe("what the table clock job finds due", () => {
  it("ends a Trading Duel start and grid 30 s past their ends, and commits a result nobody committed", () => {
    const t = (over: Partial<duel.Table>) => ({ phase: duel.PHASE.idle, dirty: false, startDeadline: T0, endsAt: T0, ...over }) as duel.Table;
    const step = (over: Partial<duel.Table>, now = T0 + LATE) => duelDue(t(over), now)?.step ?? null;
    assert.equal(step({ phase: duel.PHASE.waiting }), "expire_start");
    assert.equal(step({ phase: duel.PHASE.waiting }, T0 + CLOCK_AFTER_SECS), null, "the pages have it first");
    assert.equal(step({ phase: duel.PHASE.live }), "end_match");
    assert.equal(step({ phase: duel.PHASE.live }, T0 + CLOCK_AFTER_SECS), null);
    assert.equal(step({ phase: duel.PHASE.over, dirty: true }), "commit_table");
    assert.deepEqual([step({ phase: duel.PHASE.over }), step({})], [null, null]);
  });

  it("closes a Block Burst table past its check-in, its Seed window or its run, counted in slots", () => {
    const P = burst.TABLE_PHASE;
    const at = 1_000_000;
    const late = LATE * burst.SLOTS_PER_SEC;
    const windows = [
      [{ phase: P.assigned, assignedSlot: at }, burst.CHECKIN_SLOTS],
      [{ phase: P.seeding, seedingSlot: at }, burst.SEED_SLOTS],
      [{ phase: P.getReady, startSlot: at }, burst.END_OFFSET_SLOTS],
    ] as const;
    for (const [over, window] of windows) {
      assert.equal(burstDue(blankTable(over), at + window + late)?.step, "close");
      assert.equal(burstDue(blankTable(over), at + window + CLOCK_AFTER_SECS * burst.SLOTS_PER_SEC), null, "the hidden seconds and the pages' own close stay undisturbed");
    }
    assert.equal(burstDue(blankTable({ phase: P.closed, dirty: true }), at)?.step, "commit_table");
    assert.deepEqual([burstDue(blankTable({ phase: P.closed, dirty: false }), at), burstDue(blankTable({ phase: P.idle, dirty: false }), at)], [null, null]);
  });
});

/** A Game whose tables hold `due`; a step that lands clears its table unless `refuse` says otherwise. */
function fakeGame(id: string, tables: (Due | null | Error)[], refuse: (index: number) => string | null = () => null) {
  const sent: string[] = [];
  const g: ClockGame & { sent: string[]; tables: typeof tables } = {
    id,
    sent,
    tables,
    config: async () => ({ generation: 2, maxTables: tables.length }),
    read: async (_g, indexes) => indexes.map((i): ClockRead => { const t = tables[i]; return t instanceof Error ? t : { epoch: 4, due: t }; }),
    async send(step, ref) {
      sent.push(`${step} ${ref.index}`);
      const why = refuse(ref.index);
      if (why) throw new Error(why);
      tables[ref.index] = null;
    },
  };
  return g;
}
const close = (clock = "run 5"): Due => ({ step: "close", clock });
const run = (games: ClockGame[], prev: ClockState = emptyClockState(), over = {}) => clockRun(games, prev, { now: T0, dryRun: false, source: "here", ...over }, () => {});

describe("a run of the table clock job", () => {
  it("sends each due step once and counts it only when the table moved on", async () => {
    const g = fakeGame("block-burst", [close(), null, close()]);
    const r = await run([g]);
    assert.deepEqual(g.sent.sort(), ["close 0", "close 2"]);
    assert.deepEqual([r.done.length, r.open, r.state.owed, clockHealthy(r)], [2, [], {}, true]);
    // A send that reports success and changes nothing is not done.
    const stuckTable = fakeGame("block-burst", [close()]);
    stuckTable.send = async () => undefined;
    assert.deepEqual((await run([stuckTable])).done, []);
  });

  it("takes a refused step as done when another caller's step moved the table on", async () => {
    const g = fakeGame("block-burst", [close()]);
    g.send = async () => {
      g.tables[0] = null;
      throw new Error("close failed: WrongPhase");
    };
    assert.deepEqual((await run([g])).done, ["block-burst g2/t0 close"]);
  });

  it("tries an open step again every run and fails from the third, while the other tables go on", async () => {
    const g = fakeGame("trading-duel", [close(), null], (i) => (i === 0 ? "refused" : null));
    let state = emptyClockState();
    for (let n = 1; n <= CLOCK_RUNS_BEFORE_STUCK; n++) {
      g.tables[1] = close(`run ${n}`);
      const r = await run([g], state);
      assert.deepEqual(r.done, ["trading-duel g2/t1 close"]);
      assert.equal(clockHealthy(r), n < CLOCK_RUNS_BEFORE_STUCK, `run ${n}`);
      state = r.state;
    }
    // The same table at a later deadline is a new step: its count starts again.
    g.tables[0] = close("run 99");
    assert.equal(clockHealthy(await run([g], state)), true);
  });

  it("counts a step as open when the table does not come back after the send", async () => {
    const g = fakeGame("block-burst", [close()]);
    let reads = 0;
    g.read = async () => [reads++ ? null : { epoch: 4, due: close() }];
    const r = await run([g]);
    assert.deepEqual([r.done, r.open, Object.values(r.state.owed)], [[], ["block-burst g2/t0 close"], [{ runs: 1, tried: T0 }]]);
  });

  it("tries steps an earlier run left open while more new ones are due than a run gets to", async () => {
    const tables = Array.from({ length: 20 }, () => close());
    const g = fakeGame("block-burst", tables, () => "refused");
    const started: number[] = [];
    // Every send takes the whole work time, so each worker starts one step.
    g.send = async (_step, ref) => {
      started.push(ref.index);
      await new Promise((r) => setTimeout(r, 60));
      throw new Error("refused");
    };
    const owed = Object.fromEntries([18, 19].map((i) => [`block-burst g2/t${i}:4:close:run 5`, { runs: 2, tried: T0 - 60 }]));
    const r = await run([g], { ...emptyClockState(), owed }, { workMs: 50 });
    assert.equal(started.length, CLOCK_SENDS_AT_ONCE);
    assert.deepEqual(started.filter((i) => i >= 18).sort(), [18, 19].slice(0, CLOCK_RETRIES_AT_ONCE));
    assert.deepEqual(r.stuck.sort(), ["block-burst g2/t18 close", "block-burst g2/t19 close"]);
  });

  it("gives every step that keeps failing its turn, the one tried longest ago first", async () => {
    const g = fakeGame("block-burst", Array.from({ length: 24 }, () => close()), () => "refused");
    const key = (i: number) => `block-burst g2/t${i}:4:close:run 5`;
    let state: ClockState = { ...emptyClockState(), owed: Object.fromEntries(g.tables.map((_, i) => [key(i), { runs: 24 - i, tried: T0 - 60 }])) };
    const tried = new Set<number>();
    for (let n = 0; n < 24 / CLOCK_SENDS_AT_ONCE; n++) {
      g.send = async (_step, ref) => {
        tried.add(ref.index);
        await new Promise((r) => setTimeout(r, 60));
        throw new Error("refused");
      };
      state = (await run([g], state, { now: T0 + n * 60, workMs: 50 })).state;
    }
    assert.equal(tried.size, 24);
  });

  it("gets to a table no run has tried yet while lower-numbered ones have new work every run", async () => {
    const g = fakeGame("block-burst", Array.from({ length: CLOCK_SENDS_AT_ONCE + 2 }, () => close()));
    const last = g.tables.length - 1;
    const started: number[] = [];
    g.send = async (_step, ref) => {
      started.push(ref.index);
      await new Promise((r) => setTimeout(r, 60));
      g.tables[ref.index] = null;
    };
    let state = emptyClockState();
    for (let n = 0; n < 2; n++) {
      for (let i = 0; i < last; i++) g.tables[i] = close(`run ${n}`);
      state = (await run([g], state, { now: T0 + n * 60, workMs: 50 })).state;
    }
    assert.ok(started.includes(last), started.join(","));
  });

  it("loses only the part of the tables whose read got no answer", async () => {
    const tables: (Due | null)[] = Array.from({ length: 250 }, () => null);
    tables[0] = tables[150] = tables[249] = close();
    const g = fakeGame("block-burst", tables);
    const read = g.read;
    g.read = (generation, indexes, now) => (indexes[0] === 100 ? new Promise(() => {}) : read(generation, indexes, now));
    const owed = { "block-burst g2/t150:4:close:run 5": { runs: 1, tried: T0 - 60 } };
    const r = await run([g], { ...emptyClockState(), owed }, { opMs: 50 });
    assert.deepEqual(r.done.sort(), ["block-burst g2/t0 close", "block-burst g2/t249 close"]);
    assert.deepEqual([r.unread, r.state.owed, clockHealthy(r)], [["block-burst g2/t100-199"], owed, false]);
  });

  it("keeps a table's place, and fails the run, while the rollup gives no account for one that had work due", async () => {
    const g = fakeGame("block-burst", [close(), close()]);
    const read = g.read;
    g.read = async (generation, indexes, now) => (await read(generation, indexes, now)).map((r, i) => (indexes[i] === 1 ? null : r));
    const owed = { "block-burst g2/t1:4:close:run 5": { runs: 0, tried: T0 - 60 } };
    const r = await run([g], { ...emptyClockState(), owed });
    assert.deepEqual([r.done, r.unread, r.state.owed, clockHealthy(r)], [["block-burst g2/t0 close"], ["block-burst g2/t1"], owed, false]);
    // An address that never had a table is no failure.
    assert.equal(clockHealthy(await run([g])), true);
  });

  it("keeps a Game that cannot be read, or a table that does not decode, from holding up the rest, and fails the run", async () => {
    const down = fakeGame("trading-duel", [close()]);
    down.read = async () => {
      throw new Error("503");
    };
    const g = fakeGame("block-burst", [new Error("bad bytes"), close()]);
    const owed = { "trading-duel g2/t0:4:close:run 5": { runs: 2, tried: T0 - 60 } };
    const r = await run([down, g], { ...emptyClockState(), owed });
    assert.deepEqual(r.done, ["block-burst g2/t1 close"]);
    assert.deepEqual(r.unread.sort(), ["block-burst g2/t0", "trading-duel g2/t0-0"]);
    assert.deepEqual([r.state.owed, clockHealthy(r)], [owed, false]);
  });

  it("goes on with the remembered TableConfig while the base layer is down, but only one from the same network", async () => {
    const g = fakeGame("block-burst", [close()]);
    g.config = async () => {
      throw new Error("base is down");
    };
    const configs = { "block-burst": { generation: 2, maxTables: 1, at: T0 - CLOCK_CONFIG_TTL_SECS - 1, source: "here" } };
    assert.equal((await run([g], { configs, owed: {} })).done.length, 1);
    g.tables[0] = close();
    assert.deepEqual((await run([g], { configs: { "block-burst": { ...configs["block-burst"], source: "elsewhere" } }, owed: {} })).unread, ["block-burst"]);
    g.config = async () => {
      throw new WrongCluster("another network");
    };
    await assert.rejects(run([g], { configs, owed: {} }), WrongCluster);
  });

  it("starts nothing past its work time, charges no run for it, and sends nothing in a dry run", async () => {
    const g = fakeGame("block-burst", [close()]);
    const late = await run([g], emptyClockState(), { workMs: 0 });
    assert.deepEqual([g.sent, late.open.length, Object.values(late.state.owed)], [[], 1, [{ runs: 0, tried: T0 }]]);
    await run([g], emptyClockState(), { dryRun: true });
    assert.deepEqual(g.sent, []);
  });
});

describe("the table clock job on the real clients", () => {
  it("reads every Game's tables from their bytes and names the step that is due", async () => {
    const provider = {} as anchor.Provider;
    const programs = {
      duel: new anchor.Program(loadIdl("trading_duel"), provider),
      burst: new anchor.Program(loadIdl("block_puzzle"), provider),
    };
    const accounts = new Map<string, Buffer>();
    /** A table of zeros with `fields` set, in the Game's own account layout. */
    const put = async (program: anchor.Program<any>, address: PublicKey, fields: Record<string, unknown>) => {
      const coder = program.coder.accounts;
      const blank = Buffer.concat([Buffer.from(program.idl.accounts!.find((a: { name: string }) => a.name === "table")!.discriminator), Buffer.alloc(20_000)]);
      accounts.set(address.toBase58(), await coder.encode("table", { ...coder.decode("table", blank), ...fields }));
    };
    const BN = anchor.BN;
    await put(programs.duel, duel.tablePda(2, 1), { phase: duel.PHASE.waiting, startDeadline: new BN(T0 - 100) });
    await put(programs.burst, burst.tablePda(2, 1), { phase: burst.TABLE_PHASE.assigned, assignedSlot: new BN(5) });

    const conn = {
      getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => {
        assert.ok(keys.length <= 100);
        return { context: { slot: 50_000_000 }, value: keys.map((k) => { const data = accounts.get(k.toBase58()); return data ? { owner: DELEGATION_PROGRAM_ID, data } : null; }) };
      },
    };
    const client = (program: anchor.Program<any>) => ({ teeConnection: async () => conn, program });
    const games = realClockGames({ duel: client(programs.duel), burst: client(programs.burst) } as never);
    const due: Record<string, unknown> = {};
    for (const g of games) {
      const reads = await g.read(2, Array.from({ length: 100 }, (_, i) => i), T0);
      assert.equal(reads.length, 100);
      assert.equal(reads.filter((r) => r !== null).length, 1);
      due[g.id] = (reads[1] as { due: Due }).due.step;
    }
    assert.deepEqual(due, { "trading-duel": "expire_start", "block-burst": "close" });
  });

  it("ends well inside its unit's time limit, and the timer starts it every minute", () => {
    const service = readFileSync(new URL("../deploy/tesoro-table-clock.service", import.meta.url), "utf8");
    const timer = readFileSync(new URL("../deploy/tesoro-table-clock.timer", import.meta.url), "utf8");
    const limit = Number(/^TimeoutStartSec=(\d+)s$/m.exec(service)![1]);
    // Reading the TableConfig and the tables, starting work, and the last step's send (with its own read, for a Duel) and check.
    assert.ok(CLOCK_WORK_SECS + 2 * CLOCK_OP_SECS + 10 <= limit);
    assert.match(service, /src\/table-clock-cli\.ts$/m);
    assert.match(timer, /^OnCalendar=\*:\*:30$/m);
    assert.match(timer, /^Unit=tesoro-table-clock\.service$/m);
  });
});
