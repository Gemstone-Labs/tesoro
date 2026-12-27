import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { PHASE, SLOT, STATUS, TABLE_PHASE, canFinalizeTable, decodeTable, type Assignment, type Table } from "../../app/src/games/holdem/chain.ts";
import { TeeSender } from "../../app/src/lib/chain/tee-sender.ts";
import { CLUSTERS } from "../../app/src/lib/cluster-settings.ts";
import { settings } from "./env.ts";
import { onFakeTime } from "./fake-time.ts";
import { memorySweepStore, safetySweep, type Head, type SweepDeps } from "./safety-sweep.ts";
import { fileSessionStore, readOnly } from "./tee-session.ts";
import { loadIdl } from "./runtime.ts";
import { GRACE_SECS } from "./safety-sweep.ts";
import {
  CLAIM_AFTER_SECS,
  CONFIG_TTL_SECS,
  OP_LIMIT_SECS,
  REVEAL_HARD_SECS,
  REVEAL_PERIOD_SECS,
  REVEAL_RUN_BUDGET_SECS,
  REVEAL_TARGET_DELAY_SECS,
  REVEAL_WORK_SECS,
  RETRY_WORKERS,
  RUNS_BEFORE_STUCK,
  SENDS_AT_ONCE,
  WrongCluster,
  claimTimeoutsOn,
  commitDue,
  configSource,
  fileRevealStore,
  owedKey,
  realRevealDeps,
  reportHealthy,
  revealContext,
  revealDue,
  revealRun,
  runCapacity,
  stalledKey,
  turnClockStalled,
  type RevealDeps,
  type RevealOptions,
  type RevealState,
  type TableRead,
  type TableRef,
} from "./holdem-reveal.ts";

const T0 = 1_900_000_000;
/** A turn clock that runs out long after any test ends. */
const FAR = T0 + 1_000_000;
const table = (index: number, over: Partial<Table> = {}): Table =>
  ({ generation: 2, index, epoch: 4, tablePhase: TABLE_PHASE.live, status: STATUS.live, handNo: 3, phase: PHASE.flop, toAct: 1, missed: [0, 0], deadline: FAR, revealOwed: false, closedSlot: 0, dirty: false, ...over }) as Table;
const closed = (index: number, over: Partial<Table> = {}) => table(index, { revealOwed: true, closedSlot: 500, deadline: T0 - 3_600, ...over });
/** What the rollup sender throws for a refused instruction. */
const refused = (name: string, code: number) => new Error(`reveal failed 5sig: {"InstructionError":[1,{"Custom":${code}}]}\nProgram log: AnchorError thrown in programs/holdem/src/engine.rs:146. Error Code: ${name}. Error Number: ${code}. Error Message: x.`);

/**
 * A rollup with `tables`; a reveal that lands moves its table to the next street, and a timeout claim is refused, as the
 * program refuses it, unless it names the table's current deadline.
 */
function world(tables: (Table | null)[], over: Partial<RevealDeps> = {}) {
  const sent: string[] = [];
  const calls = { config: 0, tables: 0, base: 0 };
  const sponsor = { pays: true };
  /** Base's copy of each table, and whether a commit that lands on the rollup also reaches base. */
  const bases: (Table | null)[] = tables.map(() => null);
  /** `now` is the rollup's clock for the program's commit guard (`table_kit::CommitGuard`): a repeat is refused until 120 s, 240 s, ... after the last commit. */
  const net = { delivers: true, now: T0 };
  const guard = new Map<number, { tries: number; lastAt: number }>();
  const at = (ref: TableRef) => tables.findIndex((t) => t?.index === ref.index);
  const deps: RevealDeps = {
    config: async () => (calls.config++, { generation: 2, maxTables: tables.length }),
    tables: async () => (calls.tables++, tables.map((t): TableRead => (t ? { is: "table", table: { ...t } } : { is: "absent" }))),
    read: async (ref) => tables[at(ref)] ?? null,
    reveal: async (ref) => {
      const t = tables[at(ref)]!;
      if (!t.revealOwed) throw refused("NothingToReveal", 6047);
      sent.push(`reveal ${ref.index}`);
      tables[at(ref)] = { ...t, revealOwed: false, phase: t.phase + 1, deadline: FAR };
    },
    claimTimeout: async (ref, deadline) => {
      const t = tables[at(ref)]!;
      if (deadline !== t.deadline) throw refused("ClockMoved", 6049);
      sent.push(`claim ${ref.index}`);
      tables[at(ref)] = { ...t, toAct: 0, deadline: FAR };
    },
    commit: async (ref) => {
      const g = guard.get(ref.index) ?? { tries: 0, lastAt: 0 };
      if (!tables[at(ref)]!.dirty && net.now < g.lastAt + Math.min(120 << Math.min(Math.max(g.tries - 1, 0), 6), 3600)) throw refused("CommitNotDue", 6100);
      guard.set(ref.index, { tries: tables[at(ref)]!.dirty ? 1 : g.tries + 1, lastAt: net.now });
      sent.push(`commit ${ref.index}`);
      tables[at(ref)] = { ...tables[at(ref)]!, dirty: false };
      if (net.delivers) bases[at(ref)] = { ...tables[at(ref)]! };
    },
    baseTable: async (ref) => (calls.base++, bases[at(ref)] ?? null),
    sponsorCanPay: async () => sponsor.pays,
    sleep: async () => {},
    clock: () => Date.now(),
    log: () => {},
    ...over,
  };
  return { deps, sent, calls, tables, sponsor, bases, net, guard };
}
const opts = (over: Partial<RevealOptions> = {}): RevealOptions => ({ now: T0, dryRun: false, claimTimeouts: true, ...over });
const fresh: RevealState = { owed: {} };
/** A run whose time limits are what the test is about: on a mocked clock, so a busy machine cannot change what it reaches. */
const timedRun = (...run: Parameters<typeof revealRun>) => onFakeTime(() => revealRun(...run));

describe("the Hold'em reveal job: what it picks", () => {
  it("picks a Live table whose live Match owes a reveal, and nothing else", () => {
    assert.equal(revealDue(closed(0)), true);
    assert.equal(revealDue(table(0)), false);
    assert.equal(revealDue(null), false);
    // a Match voided or over with the flag left behind shows no card
    assert.equal(revealDue(closed(0, { status: STATUS.cancelled })), false);
    assert.equal(revealDue(closed(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over })), false);
  });

  it("sends every owed reveal of the generation in one run and leaves the other tables alone", async () => {
    const w = world([table(0), closed(1), null, closed(3, { phase: PHASE.preflop }), table(4, { tablePhase: TABLE_PHASE.idle, status: STATUS.created })]);
    const r = await revealRun(w.deps, fresh, opts());
    assert.deepEqual(w.sent.sort(), ["reveal 1", "reveal 3"]);
    assert.deepEqual([r.tables, r.absent, r.unreadable, r.revealed.sort(), r.failed, r.stuck], [5, 1, [], ["g2/t1", "g2/t3"], [], []]);
    assert.equal(w.calls.tables, 1, "one batched read of the rollup");
  });

  it("has no grace and no back-off: a street that closed a second ago is revealed, after fifty quiet runs, while the safety sweep would still leave the Match alone", async () => {
    assert.ok(GRACE_SECS >= 300, "the sweep waits minutes before it steps in");
    // run after run with nothing owed changes nothing about the next one
    let state = fresh;
    for (let i = 0; i < 50; i++) state = (await revealRun(world([table(0)]).deps, state, opts({ now: T0 + i * REVEAL_PERIOD_SECS }))).state;
    const now = T0 + 50 * REVEAL_PERIOD_SECS;
    const w = world([closed(0, { deadline: now - 1 })]);
    const r = await revealRun(w.deps, state, opts({ now }));
    assert.deepEqual(w.sent, ["reveal 0"]);
    assert.deepEqual(r.revealed, ["g2/t0"]);
  });

  it("sends nothing on a dry run", async () => {
    const w = world([closed(0)]);
    const r = await revealRun(w.deps, fresh, opts({ dryRun: true }));
    assert.deepEqual([w.sent, r.revealed], [[], []]);
  });
});

describe("the Hold'em reveal job: the table it reads", () => {
  it("the IDL the keeper loads decodes the program's own 784-byte table, with its owed reveal, the ring and the commit guard", () => {
    const bytes = Buffer.from(JSON.parse(readFileSync(new URL("../fixtures/holdem-layouts.json", import.meta.url), "utf8")).table, "hex");
    assert.equal(bytes.length, 784);
    const coder = new anchor.Program(loadIdl("holdem"), new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(Keypair.generate()), {})).coder.accounts;
    const raw = coder.decode("table", bytes);
    const t = decodeTable(Keypair.generate().publicKey, raw);
    assert.deepEqual([t.generation, t.index, t.epoch, t.handNo, t.revealOwed, t.closedSlot], [1, 3, 7, 3, true, 0x010203040506]);
    assert.equal(revealDue(t), true);
    assert.equal(owedKey(t), `1:3:7:3:${PHASE.flop}:${0x010203040506}`);
    // what follows the reveal fields in the account is still where the decoder looks for it
    assert.deepEqual(t.ring.map((x) => x.state), [SLOT.free, SLOT.done, SLOT.free, SLOT.reserved, SLOT.free, SLOT.free, SLOT.free, SLOT.free]);
    assert.deepEqual([raw.commit.tries, raw.commit.lastAt.toNumber()], [2, 1234]);
  });
});

describe("the Hold'em reveal job: races and failures", () => {
  it("counts a reveal a Player's page sent first as done: the program says nothing is owed and the table agrees", async () => {
    const w = world([closed(0)]);
    const raced: RevealDeps = { ...w.deps, reveal: async (ref) => ((w.tables[0] = { ...w.tables[0]!, revealOwed: false, phase: PHASE.turn }), w.deps.reveal(ref)) };
    const r = await revealRun(raced, fresh, opts());
    assert.deepEqual([r.revealed, r.failed], [["g2/t0"], []]);
  });

  it("counts it as done when the page's reveal ended the Match (NotLive)", async () => {
    const w = world([closed(0)]);
    const raced: RevealDeps = {
      ...w.deps,
      reveal: async () => {
        w.tables[0] = { ...w.tables[0]!, revealOwed: false, status: STATUS.over, tablePhase: TABLE_PHASE.over };
        throw refused("NotLive", 6007);
      },
    };
    const r = await revealRun(raced, fresh, opts());
    assert.deepEqual([r.revealed, r.failed], [["g2/t0"], []]);
  });

  it("keeps trying a reveal that fails, run after run, and calls it stuck on the third", async () => {
    const w = world([closed(0), closed(1)]);
    let tries = 0;
    const failing: RevealDeps = { ...w.deps, reveal: async (ref) => (ref.index === 0 ? Promise.reject(new Error(`reveal not confirmed ${++tries}`)) : w.deps.reveal(ref)) };
    let state = fresh;
    const stuck: number[] = [];
    for (let run = 1; run <= RUNS_BEFORE_STUCK; run++) {
      const r = await revealRun(failing, state, opts({ now: T0 + run * REVEAL_PERIOD_SECS }));
      assert.equal(r.failed.length, 1);
      assert.match(r.failed[0].error, /not confirmed/);
      stuck.push(r.stuck.length);
      state = r.state;
    }
    assert.equal(tries, RUNS_BEFORE_STUCK, "sent again in every run");
    assert.deepEqual(stuck, [0, 0, 1]);
    assert.deepEqual(w.sent, ["reveal 1"], "the other table was not held up");
    // once it lands, nothing is remembered
    const r = await revealRun(w.deps, state, opts({ now: T0 + 4 * REVEAL_PERIOD_SECS }));
    assert.deepEqual([r.revealed, r.state.owed], [["g2/t0"], {}]);
  });

  it("a later street on the same table starts its own count", async () => {
    const w = world([closed(0)]);
    const failing: RevealDeps = { ...w.deps, reveal: async () => Promise.reject(new Error("rollup down")) };
    let state = (await revealRun(failing, fresh, opts())).state;
    state = (await revealRun(failing, state, opts())).state;
    w.tables[0] = closed(0, { phase: PHASE.turn, closedSlot: 900 });
    const r = await revealRun(failing, state, opts());
    assert.deepEqual([r.stuck, Object.values(r.state.owed)], [[], [1]]);
  });

  it("reads the TableConfig once per ten minutes and survives a failed read with the one it remembers", async () => {
    const w = world([closed(0)]);
    let state = (await revealRun(w.deps, fresh, opts())).state;
    state = (await revealRun(w.deps, state, opts({ now: T0 + CONFIG_TTL_SECS - 1 }))).state;
    assert.equal(w.calls.config, 1);
    w.tables[0] = closed(0);
    const down: RevealDeps = { ...w.deps, config: async () => Promise.reject(new Error("fetch failed")) };
    const r = await revealRun(down, state, opts({ now: T0 + CONFIG_TTL_SECS + 1 }));
    assert.deepEqual(r.revealed, ["g2/t0"]);
    await assert.rejects(revealRun(down, fresh, opts()), /TableConfig/);
  });
});

describe("the Hold'em reveal job: how late a reveal can be", () => {
  const timer = readFileSync(new URL("../deploy/tesoro-holdem-reveal.timer", import.meta.url), "utf8");
  const service = readFileSync(new URL("../deploy/tesoro-holdem-reveal.service", import.meta.url), "utf8");

  it("the timer starts the job every minute and a run is stopped before the next one is due", () => {
    assert.match(timer, /^OnCalendar=\*:\*:00$/m);
    assert.equal(REVEAL_PERIOD_SECS, 60);
    assert.match(timer, /^Unit=tesoro-holdem-reveal\.service$/m);
    assert.match(timer, /^WantedBy=timers\.target$/m);
    assert.match(service, /^ExecStart=.*tsx src\/holdem-reveal-cli\.ts$/m);
    assert.equal(Number(/^TimeoutStartSec=(\d+)s$/m.exec(service)![1]), REVEAL_RUN_BUDGET_SECS);
    assert.ok(REVEAL_RUN_BUDGET_SECS < REVEAL_PERIOD_SECS, "a run that hangs is stopped before the next start, so no start is skipped");
    assert.equal(REVEAL_TARGET_DELAY_SECS, 105);
  });

  it("a run gives itself less time than systemd does, with room left to start up, save its state and tell the monitor", () => {
    assert.ok(2 * OP_LIMIT_SECS < REVEAL_WORK_SECS, "the two opening reads leave time to start steps");
    assert.ok(REVEAL_HARD_SECS + 10 + 5 <= REVEAL_RUN_BUDGET_SECS, "the report is back 15 s before the limit: 10 s for the monitor's ping, 5 s to start");
    assert.equal(runCapacity(), SENDS_AT_ONCE, "with every call as slow as its limit allows, one round of steps is sure to finish");
  });

  it("with runs a minute apart and a rollup that answers at once, every street is revealed within the target of closing, whenever it closed", async () => {
    // Forty tables; streets close at arbitrary seconds over half an hour, some right after a run read the tables.
    const tables: (Table | null)[] = Array.from({ length: 40 }, (_, i) => table(i));
    const w = world(tables);
    let waiting = new Map<number, number>();
    const worst: number[] = [];
    let state = fresh;
    let seed = 12345;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
    let sentBefore = 0;
    for (let now = T0; now < T0 + 1800; now++) {
      if ((now - T0) % REVEAL_PERIOD_SECS === 0) {
        const due = waiting;
        waiting = new Map();
        const r = await revealRun(w.deps, state, opts({ now }));
        state = r.state;
        assert.equal(w.sent.length - sentBefore, due.size, "every street that had closed was revealed by this run");
        sentBefore = w.sent.length;
        assert.deepEqual(r.failed, []);
        // a run confirms its sends inside its budget
        for (const at of due.values()) worst.push(now + REVEAL_RUN_BUDGET_SECS - at);
      }
      // streets that close in this second, after any run that started in it has read the tables
      for (let k = 0; k < 4; k++) {
        const i = rand(400);
        if (i < 40 && !tables[i]!.revealOwed) {
          tables[i] = closed(i, { closedSlot: now, deadline: now - 5 });
          waiting.set(i, now);
        }
      }
    }
    assert.ok(worst.length > 100, `${worst.length} reveals`);
    assert.ok(Math.max(...worst) <= REVEAL_TARGET_DELAY_SECS, `worst ${Math.max(...worst)}s`);
    assert.equal(Math.max(...worst), REVEAL_TARGET_DELAY_SECS, "the worst case is a street that closed right after a run read the tables");
  });
});

describe("the Hold'em reveal job: timeout claims, a separate switch", () => {
  const late = (index: number, over: Partial<Table> = {}) => table(index, { deadline: T0 - CLAIM_AFTER_SECS - 1, ...over });

  it("is on unless the keeper env says 0", () => {
    assert.equal(claimTimeoutsOn({}), true);
    assert.equal(claimTimeoutsOn({ KEEPER_HOLDEM_CLAIM_TIMEOUTS: "1" }), true);
    assert.equal(claimTimeoutsOn({ KEEPER_HOLDEM_CLAIM_TIMEOUTS: "0" }), false);
  });

  it("switched off, a turn clock an hour over is left alone and reveals still go out", async () => {
    const w = world([late(0, { deadline: T0 - 3_600 }), closed(1)]);
    const r = await revealRun(w.deps, fresh, opts({ claimTimeouts: false }));
    assert.deepEqual([w.sent, r.claimed], [["reveal 1"], []]);
  });

  it("Ben stalls facing a bet and Ana's page is closed: the run after his clock is 30 s over claims it", async () => {
    const stalled = table(0, { toAct: 1, deadline: T0 });
    const w = world([stalled]);
    let state = fresh;
    const claimedAt: number[] = [];
    for (let now = T0; now <= T0 + 180; now += REVEAL_PERIOD_SECS) {
      const r = await revealRun(w.deps, state, opts({ now }));
      state = r.state;
      if (r.claimed.length) claimedAt.push(now);
    }
    assert.deepEqual(claimedAt, [T0 + 60], "not at the deadline (the page's turn), at the first run 30 s past it");
    assert.ok(CLAIM_AFTER_SECS + REVEAL_TARGET_DELAY_SECS <= 135);
  });

  it("both Players left: one turn is claimed, then the clocks are left alone and the Match refunds both at its deadline", async () => {
    // Ana left first and her turn was claimed. Ben's turn runs out too: a third claim on one of them would hand the other the Pot.
    const benToo = late(0, { toAct: 1, missed: [1, 0] });
    assert.equal(turnClockStalled(benToo, T0), false);
    const w = world([benToo]);
    const r = await revealRun(w.deps, fresh, opts());
    assert.deepEqual([w.sent, r.claimed, r.stuck], [[], [], []]);
  });

  it("only Ana left: Ben plays on, which clears his misses, and her turns are claimed until she forfeits", () => {
    for (const misses of [0, 1, 2]) assert.equal(turnClockStalled(late(0, { toAct: 0, missed: [misses, 0] }), T0), true);
  });

  it("a claim that keeps failing on a clock still stalled fails the run on the third, like a reveal", async () => {
    const w = world([late(0)]);
    const failing: RevealDeps = { ...w.deps, claimTimeout: async () => Promise.reject(new Error("rollup down")) };
    let state = fresh;
    const stuck: number[] = [];
    for (let run = 0; run < RUNS_BEFORE_STUCK; run++) {
      const r = await revealRun(failing, state, opts());
      stuck.push(r.stuck.length);
      state = r.state;
    }
    assert.deepEqual(stuck, [0, 0, 1]);
  });

  it("when on, claims a turn clock half a minute over, and never a shuffle, a closed street or a table that is not live", async () => {
    assert.equal(turnClockStalled(late(0), T0), true);
    assert.equal(turnClockStalled(table(0, { deadline: T0 - CLAIM_AFTER_SECS }), T0), false);
    assert.equal(turnClockStalled(table(0), T0), false);
    assert.equal(turnClockStalled(late(0, { phase: PHASE.shuffle }), T0), false);
    assert.equal(turnClockStalled(late(0, { revealOwed: true }), T0), false);
    assert.equal(turnClockStalled(late(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over }), T0), false);
    const w = world([late(0), table(1), late(2, { phase: PHASE.shuffle }), closed(3)]);
    const r = await revealRun(w.deps, fresh, opts({ claimTimeouts: true }));
    assert.deepEqual(w.sent.sort(), ["claim 0", "reveal 3"]);
    assert.deepEqual(r.claimed, ["g2/t0"]);
  });

  it("a claim a Player's page beat does not fail the run", async () => {
    const w = world([late(0)]);
    const beaten: RevealDeps = { ...w.deps, claimTimeout: async () => ((w.tables[0] = table(0, { toAct: 0, deadline: T0 + 30 })), Promise.reject(refused("NotTimedOut", 6015))) };
    const r = await revealRun(beaten, fresh, opts());
    assert.deepEqual([r.claimed, r.failed, r.stuck], [[], [], []]);
  });
});

describe("the Hold'em reveal job: a timeout claim is for the clock it saw (review finding 1)", () => {
  const late = (index: number, over: Partial<Table> = {}) => table(index, { toAct: 1, deadline: T0 - CLAIM_AFTER_SECS - 1, ...over });

  it("reads the table again before the send and names that read's deadline", async () => {
    const w = world([late(0)]);
    const named: number[] = [];
    const deps: RevealDeps = { ...w.deps, claimTimeout: async (ref, deadline) => (named.push(deadline), w.deps.claimTimeout(ref, deadline)) };
    const r = await revealRun(deps, fresh, opts());
    assert.deepEqual([named, r.claimed], [[T0 - CLAIM_AFTER_SECS - 1], ["g2/t0"]]);
  });

  it("Ben moves after the batch read: the read before the send sees Ana's fresh clock and no claim is sent", async () => {
    const w = world([late(0)]);
    // the batch read saw Ben's dead clock; by the time the step reads again, Ben has bet and Ana is on a fresh clock
    const deps: RevealDeps = { ...w.deps, tables: async (...a) => { const seen = await w.deps.tables(...a); w.tables[0] = table(0, { toAct: 0, deadline: T0 + 25 }); return seen; } };
    const r = await revealRun(deps, fresh, opts());
    assert.deepEqual([w.sent, r.claimed, r.failed, r.state.owed], [[], [], [], {}]);
  });

  it("Ben moves between that read and the claim landing: the program refuses the stale claim and Ana's clock is untouched", async () => {
    const w = world([late(0)]);
    const anasTurn = table(0, { toAct: 0, deadline: T0 + 25 });
    const deps: RevealDeps = { ...w.deps, claimTimeout: async (ref, deadline) => ((w.tables[0] = anasTurn), w.deps.claimTimeout(ref, deadline)) };
    const r = await revealRun(deps, fresh, opts());
    assert.deepEqual(w.sent, [], "the claim named Ben's deadline; the table's is Ana's now");
    assert.equal(w.tables[0], anasTurn);
    assert.deepEqual([r.claimed, r.failed, r.stuck, r.state.owed], [[], [], [], {}]);
  });

  it("a later clock on the same street is its own claim, with its own count", () => {
    assert.notEqual(stalledKey(late(0)), stalledKey(late(0, { deadline: T0 - CLAIM_AFTER_SECS - 2 })));
    assert.notEqual(stalledKey(late(0)), stalledKey(late(0, { toAct: 0 })));
  });
});

describe("the Hold'em reveal job: a read that failed is not 'nothing there' (review finding 3)", () => {
  it("a populated table this build cannot decode fails the run and keeps what was known about it", async () => {
    const w = world([closed(0), table(1)]);
    const key = owedKey(closed(0));
    const blind: RevealDeps = { ...w.deps, tables: async () => [{ is: "unreadable", index: 0, error: "Invalid bool: 2" }, { is: "table", table: table(1) }] };
    const r = await revealRun(blind, { owed: { [key]: 2 }, seen: { [key]: T0 - 120 } }, opts());
    assert.deepEqual([r.tables, r.absent, r.unreadable], [2, 0, ["g2/t0"]]);
    assert.equal(reportHealthy(r), false, "the monitor is told");
    assert.deepEqual([r.state.owed, r.state.seen], [{ [key]: 2 }, { [key]: T0 - 120 }], "the count is not reset by a run that could not look");
    assert.deepEqual(w.sent, []);
  });

  it("when the rollup does not give the tables the run fails and the open steps keep their counts", async () => {
    const w = world([closed(0)]);
    const key = owedKey(closed(0));
    const down: RevealDeps = { ...w.deps, tables: async () => Promise.reject(new Error("fetch failed")) };
    const prev: RevealState = { owed: { [key]: 2 }, seen: { [key]: T0 - 120 } };
    const err = await revealRun(down, prev, opts()).catch((e) => e);
    assert.match(err.message, /did not give the tables: fetch failed/);
    assert.deepEqual([err.state.owed, err.state.seen], [prev.owed, prev.seen]);
    assert.deepEqual(err.state.config.generation, 2);
    // the next run that does read counts on from there: the third run in a row is stuck
    const failing: RevealDeps = { ...w.deps, reveal: async () => Promise.reject(new Error("not confirmed")) };
    assert.deepEqual((await revealRun(failing, err.state, opts())).stuck, ["reveal g2/t0"]);
  });

  it("a send that failed is done only when a read shows it: a read that fails, or shows no table, leaves it open", async () => {
    for (const read of [async () => Promise.reject(new Error("fetch failed")), async () => null] as RevealDeps["read"][]) {
      const w = world([closed(0)]);
      const deps: RevealDeps = { ...w.deps, reveal: async () => Promise.reject(new Error("blockhash not found")), read };
      const r = await revealRun(deps, fresh, opts());
      assert.deepEqual([r.revealed, r.failed.length, Object.values(r.state.owed)], [[], 1, [1]]);
      assert.match(r.failed[0].error, /blockhash not found; and (the table could not be read again|the rollup now shows no table)/);
    }
  });

  it("a claim whose table cannot be read before the send is not sent and stays open", async () => {
    const w = world([table(0, { deadline: T0 - CLAIM_AFTER_SECS - 1 })]);
    const r = await revealRun({ ...w.deps, read: async () => Promise.reject(new Error("fetch failed")) }, fresh, opts());
    assert.deepEqual([w.sent, r.claimed, r.failed.length], [[], [], 1]);
  });
});

describe("the Hold'em reveal job: slow and hanging calls (review finding 5)", () => {
  const never = () => new Promise<never>(() => {});
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  /** The limits at a hundredth of their size: a call may take 50 ms, steps start for 150 ms, the report is due at 300 ms. */
  const fast = { opLimitMs: 50, workMs: 150, hardMs: 300 };

  it("a reveal that never answers costs its own table one time limit and holds up nobody else", async () => {
    const w = world([closed(0), closed(1), table(2, { deadline: T0 - 100 }), closed(3)]);
    const deps: RevealDeps = { ...w.deps, reveal: (ref) => (ref.index === 0 ? never() : w.deps.reveal(ref)) };
    const { value: r, took } = await timedRun(deps, fresh, opts(fast));
    assert.equal(took, fast.opLimitMs);
    assert.deepEqual([r.revealed.sort(), r.claimed], [["g2/t1", "g2/t3"], ["g2/t2"]]);
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0].error, /the reveal on g2\/t0 got no answer/);
  });

  it("a rollup that loses every reply costs the run no time: the send ends at once, and the table read again shows what landed", async () => {
    const w = world(Array.from({ length: 12 }, (_, i) => closed(i)));
    const none = Promise.reject(new TypeError("fetch failed"));
    none.catch(() => {});
    const conn = { getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58() }), sendRawTransaction: () => none, getSignatureStatuses: () => none } as unknown as Connection;
    const key = Keypair.generate();
    const signer = { publicKey: key.publicKey, signTransaction: async <T>(tx: T) => ((tx as Transaction).sign(key), tx) };
    const deps: RevealDeps = {
      ...w.deps,
      // It lands every time; only the replies are lost.
      reveal: async (ref) => {
        await w.deps.reveal(ref);
        await new TeeSender().send(conn, "reveal", [SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: key.publicKey, lamports: ref.index + 1 })], signer);
      },
    };
    // A tenth of the real limits, so that signing twelve transactions is small beside them.
    const tenth = { opLimitMs: 500, workMs: 1_500, hardMs: 3_000 };
    const began = Date.now();
    const r = await revealRun(deps, fresh, opts(tenth));
    const took = Date.now() - began;
    assert.deepEqual([r.revealed.length, r.failed], [12, []]);
    assert.ok(took < tenth.opLimitMs, `took ${took} ms: no send may use up its time limit`);
  });

  it("with every call hanging, the run still returns by its hard limit with everything open and nothing forgotten", async () => {
    const tables = Array.from({ length: 30 }, (_, i) => closed(i));
    const w = world(tables);
    const deps: RevealDeps = { ...w.deps, reveal: never, read: never };
    const { value: r, took } = await timedRun(deps, fresh, opts(fast));
    assert.ok(took <= fast.hardMs, `took ${took} ms`);
    assert.equal(r.failed.length + r.deferred.length, 30);
    assert.equal(Object.keys(r.state.seen!).length, 30, "every closed street is remembered with when it was first seen");
    assert.ok(r.deferred.length > 0 && r.failed.length >= SENDS_AT_ONCE);
  });

  it("a hanging table read or TableConfig read fails the run in one time limit, not at systemd's", async () => {
    const w = world([closed(0)]);
    const read = await onFakeTime(() => assert.rejects(revealRun({ ...w.deps, tables: never }, fresh, opts(fast)), /the table read got no answer/));
    const config = await onFakeTime(() => assert.rejects(revealRun({ ...w.deps, config: never }, fresh, opts(fast)), /TableConfig could not be read/));
    assert.deepEqual([read.took, config.took], [fast.opLimitMs, fast.opLimitMs]);
  });

  it("fair across runs: what a run did not reach goes first in the next, ahead of streets that closed later", async () => {
    // Every reveal takes 40 ms; steps start for 60 ms, eight side by side: two rounds, sixteen of the forty.
    const tables = Array.from({ length: 40 }, (_, i) => closed(i, { closedSlot: 500 + i }));
    const w = world(tables);
    const slow: RevealDeps = { ...w.deps, reveal: async (ref) => (await wait(40), w.deps.reveal(ref)) };
    const limits = { opLimitMs: 200, workMs: 60, hardMs: 400 };
    const { value: first } = await timedRun(slow, fresh, opts(limits));
    assert.deepEqual([first.revealed.length, first.deferred.length], [2 * SENDS_AT_ONCE, 40 - 2 * SENDS_AT_ONCE]);
    assert.deepEqual(first.state.owed, {}, "a step the run never started is not charged a failed run");
    const left = first.deferred.map((d) => d.replace("reveal ", ""));
    // a minute later new streets have closed on the tables that were served, at lower indexes
    for (const name of first.revealed) {
      const i = Number(name.split("/t")[1]);
      tables[i] = closed(i, { phase: PHASE.turn, closedSlot: 900 + i });
    }
    const { value: second } = await timedRun(slow, first.state, opts({ ...limits, now: T0 + REVEAL_PERIOD_SECS }));
    const served = second.revealed.slice(0, Math.min(left.length, second.revealed.length));
    assert.ok(served.every((name) => left.includes(name)), `the older ones first: ${served.join(" ")}`);
    // run after run, everything is served
    let state = second.state;
    for (let run = 2; run < 12; run++) state = (await timedRun(slow, state, opts({ ...limits, now: T0 + run * REVEAL_PERIOD_SECS }))).value.state;
    assert.ok(tables.every((t) => !t.revealOwed));
    assert.deepEqual(state.seen, {});
  });

  it("a reveal refused as too soon is sent once more in the same run", async () => {
    const w = world([closed(0)]);
    let n = 0;
    const r = await revealRun({ ...w.deps, reveal: async (ref) => (n++ === 0 ? Promise.reject(refused("RevealTooSoon", 6048)) : w.deps.reveal(ref)) }, fresh, opts());
    assert.deepEqual([n, r.revealed, r.failed], [2, ["g2/t0"], []]);
  });

  it("an answer that comes after the run returned changes nothing in its report", async () => {
    const w = world([closed(0)]);
    let answer!: () => void;
    const deps: RevealDeps = { ...w.deps, reveal: () => new Promise<void>((r) => (answer = r)), read: never };
    const r = await revealRun(deps, fresh, opts(fast));
    const before = JSON.stringify(r);
    answer();
    await wait(20);
    assert.equal(JSON.stringify(r), before);
  });
});

describe("the Hold'em reveal job: a finished table nobody committed (review finding 6)", () => {
  const match = new PublicKey(Buffer.alloc(32, 7));
  const ring = (state: number) => [{ state, tesoroMatch: match, epoch: 4, at: T0 - 300 }] as unknown as Table["ring"];
  const over = (dirty: boolean) => table(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over, dirty, tesoroMatch: match, ring: ring(SLOT.done) });

  it("picks a finished or given-up table that is still dirty, and no table mid-Match", () => {
    assert.equal(commitDue(over(true)), true);
    assert.equal(commitDue(over(false)), false);
    assert.equal(commitDue(table(0, { tablePhase: TABLE_PHASE.idle, dirty: true })), true);
    assert.equal(commitDue(table(0, { dirty: true })), false);
  });

  it("the Sponsor is dry when the Match ends and both pages are closed: after the refill the job commits and the sweep finalizes", async () => {
    // Ana's last fold ended the Match with the Sponsor empty: the result is on the rollup only, and base still shows the slot reserved.
    const w = world([over(true)]);
    w.sponsor.pays = false;
    const base = { table: { ...over(true), ring: ring(SLOT.reserved) } };
    const deps: RevealDeps = { ...w.deps, commit: async (ref) => (await w.deps.commit(ref), void (base.table = { ...w.tables[0]! })) };
    const assignment = { tesoroMatch: match, epoch: 4, generation: 2, index: 0, startDeadline: T0 - 900 } as Assignment;
    const head: Head = { address: match, game: new PublicKey(Buffer.alloc(32, 9)), stage: "active", joined: true, openedAt: T0 - 3600, deadline: T0 + 86_400 };
    const settled: string[] = [];
    const sweep: SweepDeps = {
      scan: async () => (settled.includes("finish") ? [] : [head]),
      committed: async () => canFinalizeTable(base.table, assignment, T0),
      progress: async () => (settled.includes("finish") ? null : settled.includes("finalize") ? "closed" : "active"),
      finalize: async () => void settled.push("finalize"),
      finish: async () => void settled.push("finish"),
      refund: async () => void settled.push("refund"),
    };
    const sweepStore = memorySweepStore();

    // Dry: run after run nothing is sent, the monitor hears of it on the third, and the sweep has nothing to finalize.
    let state = fresh;
    const healthy: boolean[] = [];
    for (let run = 0; run < RUNS_BEFORE_STUCK; run++) {
      const r = await revealRun(deps, state, opts({ now: T0 + run * REVEAL_PERIOD_SECS }));
      assert.match(r.failed[0].error, /the Sponsor cannot pay for the commit/);
      healthy.push(reportHealthy(r));
      state = r.state;
    }
    assert.deepEqual([w.sent, healthy], [[], [true, true, false]]);
    await safetySweep(sweep, sweepStore, { now: T0 + 600 });
    await safetySweep(sweep, sweepStore, { now: T0 + 600 + GRACE_SECS });
    assert.deepEqual(settled, [], "no committed result, no finalize");

    // The operator refills the Sponsor. The next run commits; no Player's page was involved.
    w.sponsor.pays = true;
    const r = await revealRun(deps, state, opts({ now: T0 + 3 * REVEAL_PERIOD_SECS }));
    assert.deepEqual([w.sent, r.committed, r.failed, r.state.owed, r.state.seen], [["commit 0"], ["g2/t0"], [], {}, {}]);
    assert.equal(w.tables[0]!.dirty, false);

    // Base now holds the result: the sweep sees the commit, waits its grace and finalizes and closes the Match.
    const t = T0 + 2 * GRACE_SECS + 700;
    await safetySweep(sweep, sweepStore, { now: t });
    await safetySweep(sweep, sweepStore, { now: t + GRACE_SECS });
    assert.deepEqual(settled, ["finalize", "finish"]);
    // and the job has nothing more to do
    assert.deepEqual((await revealRun(deps, r.state, opts({ now: T0 + 4 * REVEAL_PERIOD_SECS }))).committed, []);
  });

  it("a commit that fails, or a Sponsor that cannot be read, leaves the result due", async () => {
    const w = world([over(true)]);
    const failing = await revealRun({ ...w.deps, commit: async () => Promise.reject(new Error("rollup down")) }, fresh, opts());
    assert.deepEqual([failing.committed, failing.failed.map((f) => f.step)], [[], ["commit"]]);
    const blind = await revealRun({ ...w.deps, sponsorCanPay: async () => Promise.reject(new Error("fetch failed")) }, fresh, opts());
    assert.match(blind.failed[0].error, /the Sponsor could not be read/);
    assert.deepEqual(w.sent, []);
  });

  it("reads the Sponsor once a run, however many tables wait for a commit", async () => {
    const w = world([over(true), { ...over(true), index: 1 }, { ...over(true), index: 2 }]);
    let reads = 0;
    const r = await revealRun({ ...w.deps, sponsorCanPay: async () => (reads++, true) }, fresh, opts());
    assert.deepEqual([reads, r.committed.length], [1, 3]);
  });
});

describe("the Hold'em reveal job: starting with the base layer down (review finding 2)", () => {
  const DEVNET = CLUSTERS.test.solana.genesisHash;
  /** The job as the CLI builds it, on a base RPC that answers `getGenesisHash` with `genesis` or does not answer at all. */
  function job(genesis: string | null) {
    const asked: string[] = [];
    const fetchFn = (async (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body);
      asked.push(body.method);
      if (genesis === null) throw new TypeError("fetch failed");
      if (body.method === "getGenesisHash") return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: genesis }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value: null } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const env = { KEEPER_RPC: "http://127.0.0.1:1", KEEPER_GPA_RPC: "http://127.0.0.1:1" } as NodeJS.ProcessEnv;
    const s = settings([], env);
    process.env.KEEPER_SECRET_KEY = JSON.stringify(Array.from(Keypair.generate().secretKey));
    try {
      const ctx = revealContext(s, new Connection(s.rpc, { fetch: fetchFn, disableRetryOnRateLimit: true }));
      return { ctx, asked, source: configSource(DEVNET, s.rpc) };
    } finally {
      delete process.env.KEEPER_SECRET_KEY;
    }
  }

  it("builds its key and chain clients without asking the base layer anything", () => {
    const { ctx, asked } = job(null);
    assert.ok(ctx.hsigner.publicKey);
    assert.deepEqual(asked, [], "no genesis check and no balance read on the way to the rollup");
  });

  it("with the base layer down it reveals on the rollup from the TableConfig it remembers", async () => {
    const { ctx, asked, source } = job(null);
    const w = world([closed(0)]);
    const real = realRevealDeps(ctx);
    const deps: RevealDeps = { ...w.deps, config: real.config };
    const prev: RevealState = { owed: {}, config: { generation: 2, maxTables: 1, at: T0 - CONFIG_TTL_SECS - 1, source } };
    const r = await revealRun(deps, prev, opts({ source }));
    assert.ok(asked.includes("getGenesisHash"), "the base layer was asked and did not answer");
    assert.deepEqual([w.sent, r.revealed, r.state.config], [["reveal 0"], ["g2/t0"], prev.config]);
  });

  it("a TableConfig remembered from another RPC or cluster is not used", async () => {
    const { ctx, source } = job(null);
    const w = world([closed(0)]);
    const prev: RevealState = { owed: {}, config: { generation: 2, maxTables: 1, at: T0 - 5, source: configSource(DEVNET, "https://another.example") } };
    await assert.rejects(revealRun({ ...w.deps, config: realRevealDeps(ctx).config }, prev, opts({ source })), /none is remembered for this cluster and RPC/);
    assert.deepEqual(w.sent, []);
    assert.doesNotMatch(source, /127\.0\.0\.1/, "the name kept in the state file does not contain the RPC address");
  });

  it("a base RPC that answers for another network stops the run, remembered TableConfig or not", async () => {
    const { ctx, source } = job(CLUSTERS.mainnet.solana.genesisHash);
    const w = world([closed(0)]);
    const prev: RevealState = { owed: {}, config: { generation: 2, maxTables: 1, at: T0 - CONFIG_TTL_SECS - 1, source } };
    await assert.rejects(revealRun({ ...w.deps, config: realRevealDeps(ctx).config }, prev, opts({ source })), WrongCluster);
    assert.deepEqual(w.sent, []);
  });

  it("the right network is checked with each TableConfig read", async () => {
    const { ctx, asked } = job(DEVNET);
    assert.equal(await realRevealDeps(ctx).config(), null, "this fake base has no TableConfig account");
    assert.deepEqual(asked.slice(0, 2), ["getGenesisHash", "getAccountInfo"]);
  });
});

describe("the keeper's rollup session file", () => {
  it("is readable by the keeper's user only, keeps what was stored, and does not trust a file left open to others", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tee-session-")), "state", "tee-session.json");
    const store = fileSessionStore(path);
    assert.equal(store.getItem("k"), null);
    store.setItem("k", "v1");
    store.setItem("j", "v2");
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual([fileSessionStore(path).getItem("k"), fileSessionStore(path).getItem("j")], ["v1", "v2"]);
    store.removeItem("k");
    assert.equal(fileSessionStore(path).getItem("k"), null);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    // a file someone left world-readable
    writeFileSync(path, JSON.stringify({ k: "v3" }));
    chmodSync(path, 0o644);
    const warned: string[] = [];
    const wary = fileSessionStore(path, (m) => warned.push(m));
    assert.equal(wary.getItem("k"), null);
    assert.equal(statSync(path).mode & 0o777, 0o644, "reading changes nothing on disk");
    assert.equal(warned.length, 1);
    wary.setItem("k", "v4");
    assert.deepEqual([statSync(path).mode & 0o777, wary.getItem("k")], [0o600, "v4"], "the next save replaces it with a closed file");
    // a run that must write nothing reads the session and keeps no new one
    const dry = readOnly(wary);
    dry.setItem("k", "v5");
    dry.removeItem("k");
    assert.equal(wary.getItem("k"), "v4");
    assert.doesNotMatch(warned[0], /v3/, "the warning names the file, never its contents");
  });
});

describe("the Hold'em reveal job: second review", () => {
  const match = new PublicKey(Buffer.alloc(32, 7));
  const ring = (state: number, at: number) => [{ state, tesoroMatch: match, epoch: 4, at }] as unknown as Table["ring"];
  const assignment = { tesoroMatch: match, epoch: 4, generation: 2, index: 0, startDeadline: T0 - 900 } as Assignment;
  const head: Head = { address: match, game: new PublicKey(Buffer.alloc(32, 9)), stage: "active", joined: true, openedAt: T0 - 3600, deadline: T0 + 86_400 };

  it("finding 1: a commit that lands on the rollup and never reaches base is repeated by the recommit rules until base has the result, then the sweep finalizes", async () => {
    // The keeper's reveal ended the Match at T0 - 10 and the Sponsor paid: the rollup cleared `dirty`. The commit never reached base.
    const w = world([table(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over, dirty: false, tesoroMatch: match, ring: ring(SLOT.done, T0 - 10) })]);
    w.bases[0] = { ...w.tables[0]!, ring: ring(SLOT.reserved, 0) };
    w.guard.set(0, { tries: 1, lastAt: T0 - 10 });
    w.net.delivers = false;
    const settled: string[] = [];
    const sweep: SweepDeps = {
      scan: async () => (settled.includes("finish") ? [] : [head]),
      committed: async () => canFinalizeTable(w.bases[0]!, assignment, T0),
      progress: async () => (settled.includes("finish") ? null : settled.includes("finalize") ? "closed" : "active"),
      finalize: async () => void settled.push("finalize"),
      finish: async () => void settled.push("finish"),
      refund: async () => void settled.push("refund"),
    };
    let state = fresh;
    const sentAt: number[] = [];
    const run = async (secs: number) => {
      const before = w.sent.length;
      w.net.now = T0 + secs;
      const r = await revealRun(w.deps, state, opts({ now: T0 + secs }));
      state = r.state;
      if (w.sent.length > before) sentAt.push(secs);
      return r;
    };
    // Too young to doubt (the program's first repeat wait is 120 s): nothing is read on base, nothing sent.
    await run(0);
    await run(60);
    assert.deepEqual([w.sent, w.calls.base], [[], 0]);
    // 130 s after the result base still lacks it: the commit is repeated. It is lost again.
    const first = await run(120);
    assert.deepEqual([w.sent, first.committed, reportHealthy(first)], [["commit 0"], ["g2/t0"], true]);
    // No repeat before the keeper's own wait has passed.
    await run(180);
    assert.deepEqual(sentAt, [120]);
    // The outage ends. The keeper tries again after its 120 s, but the program's wait after a repeat is 240 s: refused.
    w.net.delivers = true;
    const early = await run(240);
    assert.match(early.failed[0].error, /6100/, "the stand-in's CommitNotDue");
    await run(300);
    assert.deepEqual(sentAt, [120]);
    // 240 s after the first repeat the program takes the next one, and it reaches base.
    await run(360);
    assert.deepEqual(sentAt, [120, 360]);
    assert.equal(canFinalizeTable(w.bases[0]!, assignment, T0), true);
    // Once base is seen to hold the result it is never asked about again.
    await run(480);
    const baseReads = w.calls.base;
    await run(540);
    await run(600);
    assert.deepEqual([sentAt, w.calls.base, state.owed], [[120, 360], baseReads, {}]);
    // The sweep finds the committed result and settles the Match: no page was open at any point.
    const sweepStore = memorySweepStore();
    await safetySweep(sweep, sweepStore, { now: T0 + 700 });
    await safetySweep(sweep, sweepStore, { now: T0 + 700 + GRACE_SECS });
    assert.deepEqual(settled, ["finalize", "finish"]);
  });

  it("finding 1: while base never shows the result the monitor is told from the third try on, in the runs between tries too", async () => {
    const w = world([table(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over, dirty: false, tesoroMatch: match, ring: ring(SLOT.done, T0 - 300) })]);
    w.guard.set(0, { tries: 1, lastAt: T0 - 300 });
    w.net.delivers = false;
    let state = fresh;
    const healthy: boolean[] = [];
    const sends: number[] = [];
    for (let run = 0; run < 8; run++) {
      w.net.now = T0 + run * REVEAL_PERIOD_SECS;
      const r = await revealRun(w.deps, state, opts({ now: w.net.now }));
      healthy.push(reportHealthy(r));
      sends.push(w.sent.length);
      state = r.state;
    }
    // Tries at 0 s (lands), 120 s (the program's 240 s wait after a repeat refuses it), 240 s (lands): three. From there every run is unhealthy.
    assert.deepEqual(sends, [1, 1, 1, 1, 2, 2, 2, 2]);
    assert.deepEqual(healthy, [true, true, true, true, false, false, false, false]);
  });

  it("finding 1: a result older than the program's 24 h repeat window, or one base cannot be asked about, is not repeated blindly", async () => {
    const old = world([table(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over, dirty: false, tesoroMatch: match, ring: ring(SLOT.done, T0 - 24 * 3600) })]);
    await revealRun(old.deps, fresh, opts());
    assert.deepEqual([old.sent, old.calls.base], [[], 0]);
    const w = world([table(0, { tablePhase: TABLE_PHASE.over, status: STATUS.over, dirty: false, tesoroMatch: match, ring: ring(SLOT.done, T0 - 300) })]);
    const r = await revealRun({ ...w.deps, baseTable: async () => Promise.reject(new Error("fetch failed")) }, fresh, opts());
    assert.deepEqual(w.sent, []);
    assert.match(r.failed[0].error, /base's copy of the table could not be read: fetch failed/);
  });

  it("finding 2: eight tables that fail every run do not keep eight healthy ones waiting", async () => {
    // Sixteen streets close in the same scan. Reveals on tables 0-7 never answer; a run has time for one round of eight.
    const tables = Array.from({ length: 16 }, (_, i) => closed(i));
    const w = world(tables);
    const never = () => new Promise<never>(() => {});
    const deps: RevealDeps = { ...w.deps, reveal: (ref) => (ref.index < 8 ? never() : w.deps.reveal(ref)) };
    const limits = { opLimitMs: 40, workMs: 30, hardMs: 200 };
    const { value: first } = await timedRun(deps, fresh, opts(limits));
    assert.deepEqual([first.revealed, first.deferred.length, first.failed.length], [[], 8, 8]);
    const { value: second } = await timedRun(deps, first.state, opts({ ...limits, now: T0 + REVEAL_PERIOD_SECS }));
    assert.deepEqual(second.revealed.sort(), ["g2/t10", "g2/t11", "g2/t12", "g2/t13", "g2/t14", "g2/t15", "g2/t8", "g2/t9"], "the untried eight go before the eight that failed");
    // and the failing eight are still tried, run after run
    const { value: third } = await timedRun(deps, second.state, opts({ ...limits, now: T0 + 2 * REVEAL_PERIOD_SECS }));
    assert.equal(third.failed.length, 8);
  });

  it("finding 2: among work that already failed, the one tried longest ago goes first, beside the work not tried yet", async () => {
    // Twenty-four tables fail every time; eight are tried per run, two of them from the ones tried before: every table has
    // had its try by the fourth run and none more than two.
    const w = world(Array.from({ length: 24 }, (_, i) => closed(i)));
    const tried: number[][] = [];
    let now: number[] = [];
    const deps: RevealDeps = { ...w.deps, reveal: async (ref) => (now.push(ref.index), new Promise<never>(() => {})) };
    let state = fresh;
    for (let run = 0; run < 4; run++) {
      now = [];
      state = (await timedRun(deps, state, opts({ opLimitMs: 40, workMs: 30, hardMs: 200, now: T0 + run * REVEAL_PERIOD_SECS }))).value.state;
      tried.push(now);
    }
    const times = Array.from({ length: 24 }, (_, i) => tried.flat().filter((x) => x === i).length);
    assert.deepEqual([Math.min(...times), Math.max(...times)], [1, 2], JSON.stringify(tried));
    assert.deepEqual(tried[1].filter((i) => i < 8).sort(), [0, 1], "the second run retries two and starts six new ones");
  });

  it("finding 4: a claim whose table reads as missing, or cannot be read, before the send keeps its two earlier failures and is stuck on the third", async () => {
    const late = table(0, { toAct: 1, deadline: T0 - CLAIM_AFTER_SECS - 1 });
    for (const read of [async () => null, async () => Promise.reject(new Error("fetch failed"))] as RevealDeps["read"][]) {
      const w = world([late]);
      const r = await revealRun({ ...w.deps, read }, { owed: { [stalledKey(late)]: 2 } }, opts());
      assert.deepEqual([w.sent, r.claimed, r.stuck, r.state.owed], [[], [], ["claim g2/t0"], { [stalledKey(late)]: 3 }]);
      assert.equal(reportHealthy(r), false);
    }
  });

  it("finding 8: a save that dies while writing leaves the last good state", () => {
    const path = join(mkdtempSync(join(tmpdir(), "reveal-state-")), "holdem-reveal.json");
    fileRevealStore(path).save({ owed: { a: 2 }, seen: { a: 5 } });
    // The disk fills up halfway through the next save: half the bytes are written, then the write fails.
    const dying = fileRevealStore(path, (file, data) => {
      writeFileSync(file, data.slice(0, data.length / 2));
      throw new Error("ENOSPC");
    });
    assert.throws(() => dying.save({ owed: { b: 1, c: 1, d: 1 }, seen: { b: 9, c: 9, d: 9 } }), /ENOSPC/);
    assert.deepEqual(fileRevealStore(path).load(), { owed: { a: 2 }, seen: { a: 5 } });
  });
});

describe("the Hold'em reveal job: third review", () => {
  it("a Table that failed once and is healthy again is served in the next run, however much fresh work keeps arriving", async () => {
    // Ana's reveal (table 0) failed once in a rollup hiccup. Every minute 24 new streets close elsewhere, each reveal takes
    // 20 ms, and a run starts steps for 30 ms: eight workers never get through the fresh work.
    const tables = Array.from({ length: 49 }, (_, i) => (i === 0 ? closed(0) : table(i)));
    const w = world(tables);
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    let hiccup = true;
    const deps: RevealDeps = { ...w.deps, reveal: async (ref) => (ref.index === 0 && hiccup ? Promise.reject(new Error("rollup hiccup")) : (await wait(20), w.deps.reveal(ref))) };
    const limits = { opLimitMs: 200, workMs: 30, hardMs: 400 };
    const arrive = (from: number) => {
      for (let i = from; i < from + 24; i++) tables[i] = closed(i, { phase: PHASE.preflop, closedSlot: 700 + i });
    };
    arrive(1);
    const { value: first } = await timedRun(deps, fresh, opts(limits));
    assert.ok(first.failed.some((f) => f.table === "g2/t0"));
    hiccup = false;
    arrive(25);
    const { value: second } = await timedRun(deps, first.state, opts({ ...limits, now: T0 + REVEAL_PERIOD_SECS }));
    assert.ok(second.deferred.length > 0, "there was more fresh work than the run could start");
    assert.ok(second.revealed.includes("g2/t0"), `Ana's reveal went out: ${second.revealed.join(" ")}`);
    assert.ok(second.revealed.length > RETRY_WORKERS, "and fresh work was served beside it");
  });
});
