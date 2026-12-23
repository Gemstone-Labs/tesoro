import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { DELEGATION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import type { Connection } from "@solana/web3.js";
import type { ClusterSettings } from "../../app/src/lib/cluster-settings.ts";
import { HOLDEM_PROGRAM_ID, PHASE, SLOT, STATUS, TABLE_PHASE, configPda, decodeTable, sponsorPda, tablePda, type Table } from "../../app/src/games/holdem/chain.ts";
import { programErrorName } from "../../app/src/lib/chain/program-errors.ts";
import { REVEAL_RETRY_MS, owesReveal } from "../../app/src/games/holdem/reveal.ts";
import { Budget, log, type Ctx } from "./act.ts";
import { keeperCluster } from "./cluster.ts";
import { loadPayerKey, type Settings } from "./env.ts";
import { needsRecommit } from "./recommit.ts";
import { buildRuntime } from "./runtime.ts";
import type { SessionStore } from "./tee-session.ts";

/**
 * The Hold'em reveal job: does the steps of a Hold'em Match that anyone may send when no Player's page has. One run reads
 * every table of the current generation from the rollup in one call, sends what is due and exits; a timer starts it every
 * minute. Three kinds of step:
 *
 *  - `reveal` for a closed street. A decision that closes a street (a call, a check, a deal that leaves a blind all-in)
 *    shows nothing; `reveal` shows the cards in a later slot. Both Players' pages send it. This job is for the Match where
 *    neither does: a Player who called an all-in and holds the reveal back while the other page is closed would stall it.
 *  - `claim_timeout` for a turn clock `CLAIM_AFTER_SECS` over that no page claimed (a Player who stalls against a closed
 *    page). The table is read again right before the send and the claim names the deadline that read showed, which the
 *    program checks: a claim made for one Player's clock cannot land on the next Player's. `KEEPER_HOLDEM_CLAIM_TIMEOUTS=0`
 *    turns this kind off.
 *  - `commit_table` for a finished table whose result is not committed (the Sponsor was dry when the Match ended), once
 *    the Sponsor can pay. Without it a Match that ended with both pages closed would never reach base, and so never settle.
 *  - `commit_table` again for a result whose commit landed on the rollup and never reached base (recommit.ts decides,
 *    from base's copy of the table). This is the only step that reads the base layer.
 *
 * Its selection rules are its own: no grace beyond the claim margin, no back-off, no database and none of the safety
 * sweep's state. The table is the only account these steps are told (the seats and the Sponsor follow from it) and the
 * program decides whether each is due, so the job reads nothing on the base layer but the TableConfig, kept for
 * `CONFIG_TTL_SECS`, and runs on with the remembered one when the base layer is down.
 *
 * Every call has its own time limit and the run stops starting work before systemd would stop it. Work no run has tried
 * yet goes first, oldest first; then work that was tried and failed, the one tried longest ago first. Two of the eight
 * workers take the tried work first, so neither kind can keep the other waiting. A step counts as done only when a read of the table says
 * so: a read that failed is never taken for "nothing there".
 */

/** How often the timer starts a run (keeper/deploy/tesoro-holdem-reveal.timer), seconds. */
export const REVEAL_PERIOD_SECS = 60;
/** The longest a run may take before systemd stops it (TimeoutStartSec of the service), seconds. Under the period, so a run never skips the next. */
export const REVEAL_RUN_BUDGET_SECS = 45;
/** No single call (a read, a send with its confirmation) is waited for longer than this, seconds. */
export const OP_LIMIT_SECS = 5;
/** A step is at most this many calls (a reveal: two sends and a read; a claim: a read, a send and a read; a repeated commit: base, the Sponsor, the send). */
export const CALLS_PER_STEP = 3;
/** A run starts no new step after this many seconds. */
export const REVEAL_WORK_SECS = 15;
/**
 * A run returns its report by this many seconds whatever its calls do, so its state is saved and the monitor told before
 * systemd's limit (which leaves 15 s for starting up and the monitor's ping). Steps not finished by then stay open.
 */
export const REVEAL_HARD_SECS = REVEAL_WORK_SECS + CALLS_PER_STEP * OP_LIMIT_SECS;
/**
 * The target for an owed reveal: sent within one period and one run of the street closing. It is a bound only while a
 * run reaches every step that is due, which `runCapacity` states; past that, the oldest steps go first and the rest wait
 * for the next run.
 */
export const REVEAL_TARGET_DELAY_SECS = REVEAL_PERIOD_SECS + REVEAL_RUN_BUDGET_SECS;
/** The TableConfig (a base-layer read) is kept this long. */
export const CONFIG_TTL_SECS = Number(process.env.KEEPER_REVEAL_CONFIG_TTL_SECS ?? 600);
/** Runs in a row that left the same step open before the run fails and the monitor is told. */
export const RUNS_BEFORE_STUCK = 3;
/** A turn clock is left to the Players' pages this long past its deadline before the keeper claims it, seconds. */
export const CLAIM_AFTER_SECS = 30;
/** Steps sent at the same time. */
export const SENDS_AT_ONCE = 8;
/**
 * Of those, the workers that take work tried in an earlier run first, whenever there is any: a step that failed once is
 * tried again in the next run however much new work keeps arriving. The others take new work first.
 */
export const RETRY_WORKERS = 2;
/** What the Sponsor must hold above its rent to pay one commit (`table_kit::COMMIT_COST_LAMPORTS`). */
export const COMMIT_COST_LAMPORTS = 100_000;
/** The program repeats a commit only for a result younger than this (`table_kit::COMMIT_WINDOW_SECS`); core refunds the Match by then. */
export const COMMIT_WINDOW_SECS = 24 * 60 * 60;

/**
 * How many steps one run is sure to finish when every call takes as long as its limit allows: the two opening reads leave
 * `REVEAL_WORK_SECS - 2 * OP_LIMIT_SECS` to start steps in, `SENDS_AT_ONCE` side by side.
 */
export const runCapacity = () => (Math.floor((REVEAL_WORK_SECS - 2 * OP_LIMIT_SECS) / (CALLS_PER_STEP * OP_LIMIT_SECS)) + 1) * SENDS_AT_ONCE;

/** The timeout claims are on unless the keeper env turns them off. */
export const claimTimeoutsOn = (env: NodeJS.ProcessEnv = process.env) => env.KEEPER_HOLDEM_CLAIM_TIMEOUTS !== "0";

export interface TableRef {
  generation: number;
  index: number;
}

/** One address of the generation as the rollup answered: a table, no table there, or bytes this build could not decode. */
export type TableRead = { is: "table"; table: Table } | { is: "absent" } | { is: "unreadable"; index: number; error: string };

export interface RevealDeps {
  /**
   * The Game's current generation and how many tables it may have (base layer), or null when it cannot be read. Throws
   * `WrongCluster` when the base RPC answers for another network: that is a wrong setting, never an outage to run through.
   */
  config(): Promise<{ generation: number; maxTables: number } | null>;
  /** Tables `0..maxTables` of `generation` as the rollup has them, in order. Throws when the rollup does not answer. */
  tables(generation: number, maxTables: number): Promise<TableRead[]>;
  /** One table as the rollup has it now; null only when the rollup answered that none is there. Throws when it does not answer or the bytes do not decode. */
  read(ref: TableRef): Promise<Table | null>;
  reveal(ref: TableRef): Promise<unknown>;
  /** The claim for the clock that ran out at `deadline`; the program refuses it when the table's deadline differs. */
  claimTimeout(ref: TableRef, deadline: number): Promise<unknown>;
  commit(ref: TableRef): Promise<unknown>;
  /** Base's copy of the table (what the last commit that arrived left), or null when base has none. Throws when base does not answer. */
  baseTable(ref: TableRef): Promise<Table | null>;
  /** Whether the Sponsor holds enough for one commit, read from the rollup. */
  sponsorCanPay(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Milliseconds, for the time limits. */
  clock(): number;
  log(subject: string, line: string): void;
}

export interface RevealState {
  /** The last TableConfig read, when, and the cluster and base RPC it was read from (`RevealOptions.source`). */
  config?: { generation: number; maxTables: number; at: number; source?: string };
  /** Steps a run tried and left open, by their key, with how many runs in a row. */
  owed: Record<string, number>;
  /** When each step still due was first seen (unix seconds): the oldest go first. */
  seen?: Record<string, number>;
  /** When each step still due was last started (unix seconds): what was never started goes before what was. */
  tried?: Record<string, number>;
  /** When the keeper last sent a commit for a table, by `generation:index`: the wait between its repeats. */
  commitAt?: Record<string, number>;
  /** Results seen on base, by `resultKey`: they are not asked about again. */
  onBase?: Record<string, number>;
}

export interface RevealOptions {
  /** Unix seconds. */
  now: number;
  dryRun: boolean;
  /** Also claim turn clocks nobody claimed. */
  claimTimeouts: boolean;
  /**
   * Names the cluster and base RPC of this run (`configSource`). A remembered TableConfig is used only when it was read,
   * with the cluster checked, from the same: the state file of another network or RPC is never trusted.
   */
  source?: string;
  /** Overrides for tests, milliseconds. */
  opLimitMs?: number;
  workMs?: number;
  hardMs?: number;
}

export interface RevealReport {
  /** Addresses read from the rollup, how many hold no table, and the ones whose bytes did not decode. */
  tables: number;
  absent: number;
  unreadable: string[];
  revealed: string[];
  claimed: string[];
  committed: string[];
  failed: { table: string; step: Kind; error: string }[];
  /** Steps due that this run did not get to; they are first in the next run. */
  deferred: string[];
  /** Steps still open after `RUNS_BEFORE_STUCK` runs. */
  stuck: string[];
  /** The generation this run looked at, and whether its TableConfig was read from base in this run or remembered, and how old it is (seconds). */
  generation: number;
  config: { from: "base" | "remembered"; ageSecs: number };
  state: RevealState;
}

/** Whether a run's report is a healthy one: nothing stuck and every populated address decoded. */
export const reportHealthy = (r: Pick<RevealReport, "stuck" | "unreadable">) => r.stuck.length === 0 && r.unreadable.length === 0;

export type Kind = "reveal" | "claim" | "commit" | "recommit";
const refOf = (t: Table): TableRef => ({ generation: t.generation, index: t.index });
const nameOf = (t: TableRef) => `g${t.generation}/t${t.index}`;
/** One owed reveal: a table, the Match's turn on it, the hand and the slot its street closed in. */
export const owedKey = (t: Table) => `${t.generation}:${t.index}:${t.epoch}:${t.handNo}:${t.phase}:${t.closedSlot}`;
/** One stalled turn clock: a table, the Match's turn on it, the hand, the street, the seat and the deadline that ran out. */
export const stalledKey = (t: Table) => `claim:${t.generation}:${t.index}:${t.epoch}:${t.handNo}:${t.phase}:${t.toAct}:${t.deadline}`;
/** One result waiting for its commit: a table and the Match's turn on it. */
export const dirtyKey = (t: Table) => `commit:${t.generation}:${t.index}:${t.epoch}`;
/** The results of one table that base may lack. */
export const recommitKey = (t: Table) => `recommit:${t.generation}:${t.index}`;
const tableKey = (t: TableRef) => `${t.generation}:${t.index}`;
/** One finished Match in a table's ring. */
const resultKey = (t: Table, s: Table["ring"][number]) => `${tableKey(t)}:${s.epoch}:${s.tesoroMatch.toBase58()}`;
/** The table a state key belongs to, as `generation:index`. */
const tableOfKey = (key: string) => key.replace(/^(claim|commit|recommit):/, "").split(":").slice(0, 2).join(":");

/** The job's whole selection rule for `reveal`. */
export const revealDue = (t: Table | null): t is Table => !!t && t.tablePhase === TABLE_PHASE.live && owesReveal(t);

/** The Player waiting on the one to act missed their own last turn, so nobody is playing (a move clears a Player's misses). */
const nobodyPlaying = (t: Table) => t.missed[1 - t.toAct] > 0;

/**
 * The selection rule for the timeout claims: a turn clock (never a shuffle, never a closed street) long past its deadline,
 * while the other Player still plays. When both have left, claiming on would make one of them forfeit to the other, so the
 * clocks are left alone and the Match refunds both at its deadline (founder, 2026-12-22).
 */
export const turnClockStalled = (t: Table | null, now: number): t is Table =>
  !!t && t.tablePhase === TABLE_PHASE.live && t.status === STATUS.live && !t.revealOwed && t.phase >= PHASE.preflop && t.phase <= PHASE.river && now > t.deadline + CLAIM_AFTER_SECS && !nobodyPlaying(t);

/** The selection rule for `commit_table`: a finished table (or one whose Match was given up before it began) whose result was never committed. */
export const commitDue = (t: Table | null): t is Table => !!t && t.dirty && (t.tablePhase === TABLE_PHASE.over || t.tablePhase === TABLE_PHASE.idle);

/**
 * The table with only the results a commit could still be repeated for: Done, inside the program's repeat window, and not
 * yet seen on base. `needsRecommit` (recommit.ts) judges these against base's copy.
 */
const unconfirmed = (t: Table, now: number, onBase: Record<string, number>) => ({
  ring: (t.ring ?? []).filter((s) => s.state === SLOT.done && now - s.at < COMMIT_WINDOW_SECS && !(resultKey(t, s) in onBase)),
});

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200);

/** The base RPC serves another network than the keeper's cluster. */
export class WrongCluster extends Error {}

/** A short name for a cluster and base RPC, safe to keep in the state file (an RPC address can carry a key). */
export const configSource = (genesisHash: string, rpc: string) => createHash("sha256").update(`${genesisHash}|${rpc}`).digest("hex").slice(0, 16);

/** A call that took longer than its limit. The call itself is not stopped; its answer is no longer waited for. */
export class OpTimeout extends Error {
  constructor(what: string, ms: number) {
    super(`${what} got no answer in ${ms / 1000}s`);
  }
}

function limited<T>(what: string, ms: number, call: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new OpTimeout(what, ms)), ms)));
  return Promise.race([Promise.resolve().then(call), limit]).finally(() => clearTimeout(timer));
}

interface Work {
  kind: Kind;
  key: string;
  table: Table;
}
const KIND_ORDER: Kind[] = ["reveal", "claim", "commit", "recommit"];

export async function revealRun(deps: RevealDeps, prev: RevealState, o: RevealOptions): Promise<RevealReport> {
  const opMs = o.opLimitMs ?? OP_LIMIT_SECS * 1000;
  const workMs = o.workMs ?? REVEAL_WORK_SECS * 1000;
  const hardMs = o.hardMs ?? REVEAL_HARD_SECS * 1000;
  /** Set when the run returns: a call that answers later changes nothing. */
  let returned = false;
  const started = deps.clock();
  const nowS = () => o.now + Math.floor((deps.clock() - started) / 1000);
  const report: RevealReport = {
    tables: 0,
    absent: 0,
    unreadable: [],
    revealed: [],
    claimed: [],
    committed: [],
    failed: [],
    deferred: [],
    stuck: [],
    generation: 0,
    config: { from: "remembered", ageSecs: 0 },
    state: { ...prev, owed: {}, seen: {}, tried: {}, commitAt: { ...prev.commitAt }, onBase: {} },
  };
  const state = report.state;
  const remembered = prev.config && prev.config.source === o.source ? prev.config : null;
  let cfg = remembered && o.now - remembered.at < CONFIG_TTL_SECS ? remembered : null;
  if (!cfg) {
    const read = await limited("the TableConfig read", opMs, () => deps.config()).catch((e) => {
      if (e instanceof WrongCluster) throw e;
      deps.log("-", `WARN the base layer did not give the TableConfig (${firstLine(e)})${remembered ? `; using the one read ${o.now - remembered.at}s ago` : ""}`);
      return null;
    });
    // A failed read falls back on the last one known: a base-layer outage must not stop reveals on the rollup.
    cfg = read ? { ...read, at: o.now, source: o.source } : remembered;
    if (!cfg) throw new Error("the Hold'em TableConfig could not be read and none is remembered for this cluster and RPC");
  }
  state.config = cfg;
  report.generation = cfg.generation;
  report.config = { from: cfg === remembered ? "remembered" : "base", ageSecs: o.now - cfg.at };
  const generation = cfg.generation;
  let reads: TableRead[];
  try {
    reads = await limited("the table read", opMs, () => deps.tables(generation, cfg.maxTables));
  } catch (e) {
    // Nothing was seen: what earlier runs left open stays open, with its counts, for the next run.
    throw Object.assign(new Error(`the rollup did not give the tables: ${firstLine(e)}`), { state: { ...prev, config: cfg } satisfies RevealState });
  }
  report.tables = reads.length;
  report.absent = reads.filter((r) => r.is === "absent").length;
  const blind = new Set<string>();
  for (const r of reads) {
    if (r.is !== "unreadable") continue;
    const ref = { generation, index: r.index };
    report.unreadable.push(nameOf(ref));
    blind.add(`${generation}:${r.index}`);
    deps.log(nameOf(ref), `ERROR the table's bytes do not decode with this build's IDL: ${r.error}`);
  }
  // A table that could not be looked at keeps what earlier runs recorded about it.
  for (const [key, runs] of Object.entries(prev.owed)) if (blind.has(tableOfKey(key))) state.owed[key] = runs;
  for (const [key, at] of Object.entries(prev.seen ?? {})) if (blind.has(tableOfKey(key))) state.seen![key] = at;
  for (const [key, at] of Object.entries(prev.tried ?? {})) if (blind.has(tableOfKey(key))) state.tried![key] = at;

  const tables = reads.flatMap((r) => (r.is === "table" ? [r.table] : []));
  const work: Work[] = [];
  for (const t of tables) {
    if (revealDue(t)) work.push({ kind: "reveal", key: owedKey(t), table: t });
    else if (o.claimTimeouts && turnClockStalled(t, o.now)) work.push({ kind: "claim", key: stalledKey(t), table: t });
    // Results base was seen to hold stay known while they are in the ring.
    for (const s of t.ring ?? []) if (prev.onBase?.[resultKey(t, s)]) state.onBase![resultKey(t, s)] = prev.onBase[resultKey(t, s)];
    if (commitDue(t)) work.push({ kind: "commit", key: dirtyKey(t), table: t });
    else if (needsRecommit(unconfirmed(t, o.now, state.onBase!), null, o.now, prev.commitAt?.[tableKey(t)] ?? 0)) work.push({ kind: "recommit", key: recommitKey(t), table: t });
    // Between two repeats the doubt stays, and so does its count.
    else if (prev.owed[recommitKey(t)] && needsRecommit(unconfirmed(t, o.now, state.onBase!), null, o.now, 0)) {
      state.owed[recommitKey(t)] = prev.owed[recommitKey(t)];
      if (prev.owed[recommitKey(t)] >= RUNS_BEFORE_STUCK) report.stuck.push(`recommit ${nameOf(t)}`);
    }
  }
  const firstSeen = (w: Work) => prev.seen?.[w.key] ?? o.now;
  const lastTried = (w: Work) => prev.tried?.[w.key] ?? 0;
  // Work no run has started goes first, so tables that fail every run cannot keep the others waiting; among the rest, the one
  // tried longest ago. Then the oldest, then reveals before claims before commits.
  work.sort((a, b) => lastTried(a) - lastTried(b) || firstSeen(a) - firstSeen(b) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.table.index - b.table.index);
  for (const w of work) {
    state.seen![w.key] = firstSeen(w);
    if (prev.tried?.[w.key]) state.tried![w.key] = prev.tried[w.key];
  }

  const settled = new Set<string>();
  /** Leaves the step open and counts the run. `sent` is a repeat that landed: counted, not a failure of this run. */
  const open = (w: Work, error: string, sent = false) => {
    if (returned || settled.has(w.key)) return;
    settled.add(w.key);
    const runs = (prev.owed[w.key] ?? 0) + 1;
    state.owed[w.key] = runs;
    if (!sent) report.failed.push({ table: nameOf(w.table), step: w.kind, error });
    if (runs >= RUNS_BEFORE_STUCK) report.stuck.push(`${w.kind} ${nameOf(w.table)}`);
    deps.log(nameOf(w.table), `${sent ? "WARN" : "ERROR"} ${w.kind} still due after ${runs} run(s): ${error}`);
  };
  const done = (w: Work, list: string[], line: string) => {
    if (returned || settled.has(w.key)) return;
    settled.add(w.key);
    delete state.seen![w.key];
    delete state.tried![w.key];
    list.push(nameOf(w.table));
    deps.log(nameOf(w.table), line);
  };
  const read = (w: Work) => limited(`the read of ${nameOf(w.table)}`, opMs, () => deps.read(refOf(w.table)));
  /** The table read again, as evidence: a read that fails proves nothing, so the step stays open. */
  const evidence = async (w: Work, still: (t: Table) => boolean, error: string): Promise<"done" | "open"> => {
    let after: Table | null;
    try {
      after = await read(w);
    } catch (e) {
      open(w, `${error}; and the table could not be read again: ${firstLine(e)}`);
      return "open";
    }
    if (!after) {
      open(w, `${error}; and the rollup now shows no table there`);
      return "open";
    }
    if (still(after)) {
      open(w, error);
      return "open";
    }
    return "done";
  };

  let sponsor: Promise<boolean> | undefined;
  const steps: Record<Kind, (w: Work) => Promise<void>> = {
    async reveal(w) {
      const t = w.table;
      let error = "still owed after the send";
      const send = () => limited(`the reveal on ${nameOf(t)}`, opMs, () => deps.reveal(refOf(t)));
      try {
        await send().catch(async (e) => {
          // Refused for landing in the slot the street closed in: the next slot is a moment away.
          if (programErrorName(e, HOLDEM_PROGRAM_ID.toBase58()) !== "RevealTooSoon") throw e;
          await deps.sleep(REVEAL_RETRY_MS);
          await send();
        });
      } catch (e) {
        error = firstLine(e);
      }
      if ((await evidence(w, (after) => revealDue(after) && owedKey(after) === w.key, error)) === "done") done(w, report.revealed, `reveal sent or already shown (hand ${t.handNo}, closed in slot ${t.closedSlot})`);
    },
    async claim(w) {
      // Read again right before the send: the Player may have moved since the batch read, and the claim names this read's deadline.
      let fresh: Table | null;
      try {
        fresh = await read(w);
      } catch (e) {
        return open(w, `the table could not be read before the claim: ${firstLine(e)}`);
      }
      if (!fresh) return open(w, "the rollup showed no table before the claim");
      if (!turnClockStalled(fresh, nowS()) || stalledKey(fresh) !== w.key) return done(w, [], "claim_timeout not needed: the clock moved on");
      let error = "the clock is still stalled after the claim";
      let landed = true;
      try {
        await limited(`the claim on ${nameOf(fresh)}`, opMs, () => deps.claimTimeout(refOf(fresh), fresh.deadline));
      } catch (e) {
        landed = false;
        error = firstLine(e);
      }
      if ((await evidence(w, (after) => turnClockStalled(after, nowS()) && stalledKey(after) === w.key, error)) !== "done") return;
      if (landed) done(w, report.claimed, `claim_timeout sent for the clock of seat ${fresh.toAct} (${nowS() - fresh.deadline}s over)`);
      else done(w, [], `claim_timeout not needed: the clock moved on before it landed (${error})`);
    },
    async commit(w) {
      const error = (await sendCommit(w)) ?? "the result is still not committed after the send";
      if ((await evidence(w, (after) => commitDue(after) && dirtyKey(after) === w.key, error)) === "done") done(w, report.committed, "commit_table sent: the result is on its way to base");
    },
    async recommit(w) {
      const t = w.table;
      let base: Table | null;
      try {
        base = await limited(`the base read of ${nameOf(t)}`, opMs, () => deps.baseTable(refOf(t)));
      } catch (e) {
        return open(w, `base's copy of the table could not be read: ${firstLine(e)}`);
      }
      const doubted = unconfirmed(t, o.now, state.onBase!);
      for (const s of doubted.ring) if (base?.ring.some((b) => b.state === SLOT.done && b.epoch === s.epoch && b.tesoroMatch.equals(s.tesoroMatch))) state.onBase![resultKey(t, s)] = o.now;
      if (!needsRecommit(doubted, base, o.now, prev.commitAt?.[tableKey(t)] ?? 0)) return done(w, [], "base holds the table's results");
      // Each repeat means the commit before it did not arrive: after three the monitor is told, as for any step left open.
      const error = await sendCommit(w);
      if (!error) {
        report.committed.push(nameOf(t));
        deps.log(nameOf(t), "commit_table repeated: a result is in the ring and not on base");
      }
      open(w, error ?? "a result is still not on base after a repeated commit", !error);
    },
  };
  /** Sends `commit_table` when the Sponsor can pay; returns what went wrong, or null when the commit landed on the rollup. */
  async function sendCommit(w: Work): Promise<string | null> {
    sponsor ??= limited("the Sponsor read", opMs, () => deps.sponsorCanPay());
    try {
      if (!(await sponsor)) return "the Sponsor cannot pay for the commit: refill it (admin-cli refill)";
    } catch (e) {
      return `the Sponsor could not be read: ${firstLine(e)}`;
    }
    // The wait between repeats counts from the try, landed or refused: the program's own wait grows, and a refused repeat is not sent again every minute.
    state.commitAt![tableKey(w.table)] = o.now;
    try {
      await limited(`the commit of ${nameOf(w.table)}`, opMs, () => deps.commit(refOf(w.table)));
    } catch (e) {
      return firstLine(e);
    }
    return null;
  }

  for (const [key, at] of Object.entries(state.commitAt!)) if (o.now - at >= COMMIT_WINDOW_SECS) delete state.commitAt![key];
  // Two queues, each in the order above: new work, and work tried in an earlier run. `RETRY_WORKERS` take from the second first.
  const untried = work.filter((w) => !lastTried(w));
  const retries = work.filter((w) => lastTried(w));
  const begun: Work[] = [];
  const all = Promise.all(
    Array.from({ length: Math.min(SENDS_AT_ONCE, work.length) }, async (_, worker) => {
      const [mine, others] = worker < RETRY_WORKERS ? [retries, untried] : [untried, retries];
      while (deps.clock() - started < workMs) {
        const w = mine.shift() ?? others.shift();
        if (!w) break;
        begun.push(w);
        if (o.dryRun) deps.log(nameOf(w.table), `DRY-RUN would send ${w.kind}`);
        else {
          state.tried![w.key] = o.now;
          await steps[w.kind](w).catch((e) => open(w, firstLine(e)));
        }
      }
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all, new Promise<void>((r) => (timer = setTimeout(r, Math.max(0, hardMs - (deps.clock() - started)))))]);
  clearTimeout(timer);
  if (!o.dryRun) for (const w of begun) open(w, `not finished ${hardMs / 1000}s into the run`);
  returned = true;
  for (const w of [...untried, ...retries]) {
    // Not reached: it keeps its place (first seen) and its count, and no run is charged to it.
    if (prev.owed[w.key]) state.owed[w.key] = prev.owed[w.key];
    report.deferred.push(`${w.kind} ${nameOf(w.table)}`);
  }
  if (report.deferred.length) deps.log("-", `WARN ${report.deferred.length} step(s) not reached in ${workMs / 1000}s`);
  return report;
}

export interface RevealStore {
  load(): RevealState;
  save(state: RevealState): void;
}

/** `write` is the file write (tests make it fail halfway). */
export function fileRevealStore(path: string, write: (file: string, data: string) => void = writeFileSync): RevealStore {
  return {
    load() {
      try {
        return existsSync(path) ? ({ owed: {}, ...JSON.parse(readFileSync(path, "utf8")) } as RevealState) : { owed: {} };
      } catch {
        return { owed: {} };
      }
    },
    save(state) {
      mkdirSync(dirname(path), { recursive: true });
      // Written whole beside the file, then moved into place: a save that dies while writing leaves the last good state.
      write(`${path}.tmp`, JSON.stringify(state));
      renameSync(`${path}.tmp`, path);
    },
  };
}

/**
 * What a run needs, built on this machine alone: the key is read locally and nothing asks the base layer, so a base-layer
 * outage cannot stop the job before it reaches the rollup. (The other jobs start with `loadPayer`, which checks the cluster
 * and the payer's balance on base; the balance warning stays theirs.)
 */
export function revealContext(s: Settings, conn: Connection, session: SessionStore | null = null): Ctx {
  const payer = loadPayerKey(s, (m) => log("wallet", "-", m));
  const ctx = { ...buildRuntime(s, conn, payer), budget: new Budget(s.hourlyCapLamports) };
  ctx.holdem.keepSession(session);
  return ctx;
}

/** The job's chain access: one batched rollup read for the tables, the keeper key for the sends. */
export function realRevealDeps(ctx: Ctx, cluster: ClusterSettings = keeperCluster()): RevealDeps {
  const hd = ctx.holdem;
  return {
    config: async () => {
      // The cluster is checked with every TableConfig read, the only thing this job asks the base layer.
      const genesis = await ctx.conn.getGenesisHash();
      if (genesis !== cluster.solana.genesisHash) throw new WrongCluster(`KEEPER_RPC is not ${cluster.solana.label} (genesis ${genesis}); the keeper runs on ${cluster.solana.label} only`);
      const c: any = await hd.program.account.tableConfig.fetchNullable(configPda());
      return c ? { generation: c.generation as number, maxTables: c.maxTables as number } : null;
    },
    tables: async (generation, maxTables) => {
      const conn = await hd.teeConnection(ctx.hsigner);
      const addresses = Array.from({ length: maxTables }, (_, i) => tablePda(generation, i));
      const out: TableRead[] = [];
      for (let i = 0; i < addresses.length; i += 100) {
        const { context, value } = await conn.getMultipleAccountsInfoAndContext(addresses.slice(i, i + 100));
        value.forEach((info, j) => {
          if (!info || (!info.owner.equals(DELEGATION_PROGRAM_ID) && !info.owner.equals(HOLDEM_PROGRAM_ID))) return out.push({ is: "absent" });
          try {
            out.push({ is: "table", table: { ...decodeTable(addresses[i + j], hd.program.coder.accounts.decode("table", info.data)), readSlot: context.slot } });
          } catch (e) {
            out.push({ is: "unreadable", index: i + j, error: firstLine(e) });
          }
        });
      }
      return out;
    },
    read: (ref) => hd.readTableStrict(ctx.hsigner, ref),
    reveal: (ref) => hd.reveal(ctx.hsigner, ref),
    claimTimeout: (ref, deadline) => hd.claimTimeout(ctx.hsigner, ref, deadline),
    commit: (ref) => hd.commitTable(ctx.hsigner, ref),
    baseTable: (ref) => hd.readTableOnBase(ref),
    sponsorCanPay: async () => {
      const info = await (await hd.teeConnection(ctx.hsigner)).getAccountInfo(sponsorPda());
      if (!info) throw new Error("the rollup shows no Sponsor account");
      // Rent for the account's size (the cluster's fixed rate: 3,480 lamports a byte-year, two years, 128 bytes of overhead).
      const rent = (128 + info.data.length) * 3_480 * 2;
      return info.lamports >= rent + COMMIT_COST_LAMPORTS;
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    clock: () => Date.now(),
    log: (subject, line) => log("reveal", subject, line),
  };
}
