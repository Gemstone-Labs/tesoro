import { DELEGATION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import { PublicKey, type Connection } from "@solana/web3.js";
import { BLOCK_PUZZLE_PROGRAM_ID } from "../../app/src/games/block-puzzle/chain.ts";
import * as burst from "../../app/src/games/block-puzzle/live-chain.ts";
import * as duel from "../../app/src/games/trading-duel/chain.ts";
import { programErrorName } from "../../app/src/lib/chain/program-errors.ts";
import type { ClusterSettings } from "../../app/src/lib/cluster-settings.ts";
import { log, type Ctx } from "./act.ts";
import { keeperCluster } from "./cluster.ts";
import { WrongCluster } from "./holdem-reveal.ts";

/**
 * The table clock job: ends what a Trading Duel or Block Burst Match left on its table when every page closed. The
 * instructions are anyone's to send, and the Players' pages send them; when no page does, the table would stay taken and both
 * entries locked until tesoro_core's own refund, 24 hours after the Assignment. One run reads each Game's tables from the
 * rollup, sends what is due and exits; a timer starts it every minute (keeper/deploy/tesoro-table-clock.timer).
 *
 *  - Trading Duel: `expire_start` past the start window, `end_match` past the grid.
 *  - Block Burst: `close` past the check-in window, the Seed window or the run.
 *  - Each: `commit_table` for a finished table whose result was never committed (the Sponsor was dry).
 *
 * The program decides every outcome from its own clock, so a step sent twice or beside a page's is refused and harmless.
 * Hold'em has its own job (holdem-reveal.ts). Vanguard is left out: its `claim_timeout` names no phase, so one that lands
 * late could end a turn of the Match being played.
 */

/** A window is left to the Players' pages this long past its end, seconds. */
export const CLOCK_AFTER_SECS = 30;
/** No single call is waited for longer than this, seconds. */
export const CLOCK_OP_SECS = 5;
/** A run starts no new step after this many seconds. A step is one send and one read, so a run ends well inside the unit's 45 s. */
export const CLOCK_WORK_SECS = 15;
/** Steps sent at the same time, per Game. */
export const CLOCK_SENDS_AT_ONCE = 8;
/** Of those, how many take steps an earlier run tried and left open first: new work, however much arrives, never keeps them waiting. */
export const CLOCK_RETRIES_AT_ONCE = 2;
/** Tables one read asks for (the RPC's limit per call). */
export const CLOCK_TABLES_PER_READ = 100;
/** Runs in a row that left the same step open before the run fails and the monitor is told. */
export const CLOCK_RUNS_BEFORE_STUCK = 3;
/** The TableConfig (a base-layer read) is kept this long, seconds. */
export const CLOCK_CONFIG_TTL_SECS = 600;

export type ClockStep = "expire_start" | "end_match" | "close" | "commit_table";
/** What is due on a table. `clock` changes when the step took effect: a deadline that moved on, or another phase. */
export interface Due {
  step: ClockStep;
  clock: string;
}

const over = (deadline: number, now: number) => now > deadline + CLOCK_AFTER_SECS;

export function duelDue(t: duel.Table, now: number): Due | null {
  if (t.phase === duel.PHASE.waiting && over(t.startDeadline, now)) return { step: "expire_start", clock: `${t.startDeadline}` };
  if (t.phase === duel.PHASE.live && over(t.endsAt, now)) return { step: "end_match", clock: `${t.endsAt}` };
  if (t.dirty && (t.phase === duel.PHASE.over || t.phase === duel.PHASE.idle)) return { step: "commit_table", clock: "dirty" };
  return null;
}

/** `slot` is the rollup's slot the table was read at: Block Burst's windows are counted in slots. */
export function burstDue(t: burst.Table, slot: number): Due | null {
  const past = (end: number) => slot > end + CLOCK_AFTER_SECS * burst.SLOTS_PER_SEC;
  const P = burst.TABLE_PHASE;
  if (t.phase === P.assigned && past(t.assignedSlot + burst.CHECKIN_SLOTS)) return { step: "close", clock: `check-in ${t.assignedSlot}` };
  if (t.phase === P.seeding && past(t.seedingSlot + burst.SEED_SLOTS)) return { step: "close", clock: `seed ${t.seedingSlot}` };
  if (t.phase === P.getReady && past(t.startSlot + burst.END_OFFSET_SLOTS)) return { step: "close", clock: `run ${t.startSlot}` };
  if (t.dirty && (t.phase === P.closed || t.phase === P.idle)) return { step: "commit_table", clock: "dirty" };
  return null;
}

export interface TableRef {
  generation: number;
  index: number;
}
/** One table with what is due on it; `null` where the rollup has no table, an `Error` where its bytes do not decode. */
export type ClockRead = { epoch: number; due: Due | null } | null | Error;

export interface ClockGame {
  id: string;
  /** The Game's current generation and how many tables it may have (base layer), or null when it has none. */
  config(): Promise<{ generation: number; maxTables: number } | null>;
  /** The tables `indexes`, at most `CLOCK_TABLES_PER_READ`, as the rollup has them, in order. Throws when it does not answer. */
  read(generation: number, indexes: number[], now: number): Promise<ClockRead[]>;
  send(step: ClockStep, ref: TableRef): Promise<unknown>;
}

export interface ClockState {
  configs: Record<string, { generation: number; maxTables: number; at: number; source: string }>;
  /** Steps still open after a run: how many runs in a row tried them, and the last try (0 runs: when it was first seen due), unix seconds. */
  owed: Record<string, { runs: number; tried: number }>;
}
export const emptyClockState = (): ClockState => ({ configs: {}, owed: {} });

export interface ClockOptions {
  /** Unix seconds. */
  now: number;
  dryRun: boolean;
  /** Names the cluster and base RPC (`configSource`): a remembered TableConfig is used only when it came from the same. */
  source: string;
  opMs?: number;
  workMs?: number;
}

export interface ClockReport {
  /** Steps that took effect, as `<game> g<generation>/t<index> <step>`. */
  done: string[];
  /** Steps sent, or due, that are still open. */
  open: string[];
  /** Steps open for `CLOCK_RUNS_BEFORE_STUCK` runs. */
  stuck: string[];
  /** Games not looked at, and tables whose bytes did not decode. */
  unread: string[];
  state: ClockState;
}
export const clockHealthy = (r: Pick<ClockReport, "stuck" | "unread">) => r.stuck.length === 0 && r.unread.length === 0;

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200);

function limited<T>(what: string, ms: number, call: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} got no answer in ${ms / 1000}s`)), ms)));
  return Promise.race([Promise.resolve().then(call), limit]).finally(() => clearTimeout(timer));
}

/** One run over `games`, side by side: a Game that cannot be read holds up no other. */
export async function clockRun(games: ClockGame[], prev: ClockState, o: ClockOptions, say: (subject: string, line: string) => void = (s, l) => log("clock", s, l)): Promise<ClockReport> {
  const opMs = o.opMs ?? CLOCK_OP_SECS * 1000;
  const started = Date.now();
  const workMs = o.workMs ?? CLOCK_WORK_SECS * 1000;
  const report: ClockReport = { done: [], open: [], stuck: [], unread: [], state: { configs: { ...prev.configs }, owed: {} } };

  const nowS = () => o.now + Math.floor((Date.now() - started) / 1000);
  /** Tables nothing was seen of: what earlier runs left open on them stays open. */
  const unseen = (name: string, why: unknown, of: (key: string) => boolean) => {
    report.unread.push(name);
    say(name, `ERROR not looked at: ${firstLine(why)}`);
    for (const [key, was] of Object.entries(prev.owed)) if (of(key)) report.state.owed[key] = was;
  };
  const leaveOpen = (key: string, name: string, why: string, tried: boolean) => {
    const before = prev.owed[key];
    const runs = (before?.runs ?? 0) + (tried ? 1 : 0);
    report.state.owed[key] = tried ? { runs, tried: nowS() } : (before ?? { runs: 0, tried: o.now });
    report.open.push(name);
    if (runs >= CLOCK_RUNS_BEFORE_STUCK) report.stuck.push(name);
    say(name, `${tried ? "ERROR" : "WARN"} still due after ${runs} run(s): ${why}`);
  };

  async function configOf(g: ClockGame): Promise<{ generation: number; maxTables: number } | null> {
    const known = prev.configs[g.id]?.source === o.source ? prev.configs[g.id] : undefined;
    if (known && o.now - known.at < CLOCK_CONFIG_TTL_SECS) return known;
    try {
      const read = await limited("the TableConfig read", opMs, () => g.config());
      if (read) report.state.configs[g.id] = { ...read, at: o.now, source: o.source };
      else delete report.state.configs[g.id];
      return read;
    } catch (e) {
      // A base-layer outage must not stop what is due on the rollup; another network is a wrong setting, never an outage.
      if (e instanceof WrongCluster || !known) throw e;
      say(g.id, `WARN ${firstLine(e)}; using the TableConfig read ${o.now - known.at}s ago`);
      return known;
    }
  }

  async function game(g: ClockGame) {
    const cfg = await configOf(g);
    if (!cfg) return;
    const { generation } = cfg;
    const at = (index: number) => `${g.id} g${generation}/t${index}`;
    // Side by side, each on its own: a part that fails or answers too late loses only its own tables.
    const parts = Array.from({ length: Math.ceil(cfg.maxTables / CLOCK_TABLES_PER_READ) }, (_, p) =>
      Array.from({ length: Math.min(CLOCK_TABLES_PER_READ, cfg.maxTables - p * CLOCK_TABLES_PER_READ) }, (_, i) => p * CLOCK_TABLES_PER_READ + i),
    );
    const reads = (
      await Promise.all(
        parts.map(async (indexes) => {
          try {
            return await limited("the table read", opMs, () => g.read(generation, indexes, nowS()));
          } catch (e) {
            const keys = indexes.map((i) => `${at(i)}:`);
            unseen(`${at(indexes[0])}-${indexes[indexes.length - 1]}`, e, (key) => keys.some((k) => key.startsWith(k)));
            return indexes.map(() => undefined);
          }
        }),
      )
    ).flat();
    const work: { index: number; name: string; key: string; due: Due }[] = [];
    reads.forEach((r, index) => {
      if (r === undefined) return;
      const waited = (key: string) => key.startsWith(`${at(index)}:`);
      if (r === null && Object.keys(prev.owed).some(waited)) unseen(at(index), "an earlier run left a step open here, and the rollup now gives no table", waited);
      else if (r instanceof Error) {
        report.unread.push(at(index));
        say(at(index), `ERROR the table's bytes do not decode with this build: ${firstLine(r)}`);
      } else if (r?.due) work.push({ index, name: `${at(index)} ${r.due.step}`, key: `${at(index)}:${r.epoch}:${r.due.step}:${r.due.clock}`, due: r.due });
    });
    // The one tried, or first seen due, longest ago goes first: a step that fails, and new work, join at the back, so every table gets its turn.
    const since = (w: (typeof work)[number]) => prev.owed[w.key]?.tried ?? o.now;
    const queue = work.sort((a, b) => since(a) - since(b));
    const fresh = queue.filter((w) => !prev.owed[w.key]?.runs);
    const retries = queue.filter((w) => prev.owed[w.key]?.runs);

    /** Whether the same step is still due on the table, from a fresh read. */
    const stillDue = async (w: (typeof work)[number]) => {
      const [r] = await limited("the table read", opMs, () => g.read(generation, [w.index], nowS()));
      if (r instanceof Error) throw r;
      if (!r) throw new Error("the rollup did not give the table");
      return !!r.due && `${at(w.index)}:${r.epoch}:${r.due.step}:${r.due.clock}` === w.key;
    };
    async function step(w: (typeof work)[number]) {
      let why = "nothing changed after the send";
      try {
        await limited(w.due.step, opMs, () => g.send(w.due.step, { generation, index: w.index }));
      } catch (e) {
        why = programErrorName(e) ?? firstLine(e);
      }
      try {
        if (await stillDue(w)) return leaveOpen(w.key, w.name, why, true);
      } catch (e) {
        return leaveOpen(w.key, w.name, `${why}; and the table could not be read again: ${firstLine(e)}`, true);
      }
      report.done.push(w.name);
      say(w.name, "done: the table moved on");
    }
    await Promise.all(
      Array.from({ length: CLOCK_SENDS_AT_ONCE }, async (_, worker) => {
        const [mine, others] = worker < CLOCK_RETRIES_AT_ONCE ? [retries, fresh] : [fresh, retries];
        for (let w = mine.shift() ?? others.shift(); w; w = mine.shift() ?? others.shift()) {
          if (o.dryRun) say(w.name, "DRY-RUN would send");
          else if (Date.now() - started >= workMs) leaveOpen(w.key, w.name, "not reached in this run", false);
          else await step(w);
        }
      }),
    );
  }

  await Promise.all(
    games.map((g) =>
      game(g).catch((e) => {
        if (e instanceof WrongCluster) throw e;
        unseen(g.id, e, (key) => key.startsWith(`${g.id} `));
      }),
    ),
  );
  return report;
}

/** The two Games' chain access: batched rollup reads, and the keeper key for the sends. */
export function realClockGames(ctx: Ctx, cluster: ClusterSettings = keeperCluster()): ClockGame[] {
  const config = (program: any, address: PublicKey) => async () => {
    const genesis = await ctx.conn.getGenesisHash();
    if (genesis !== cluster.solana.genesisHash) throw new WrongCluster(`KEEPER_RPC is not ${cluster.solana.label} (genesis ${genesis})`);
    const c = await program.account.tableConfig.fetchNullable(address);
    return c ? { generation: c.generation as number, maxTables: c.maxTables as number } : null;
  };
  /** Reads the tables in one call and decodes each on its own. */
  const reader =
    (tee: () => Promise<Connection>, program: PublicKey, pda: (generation: number, index: number) => PublicKey, view: (address: PublicKey, data: Buffer, slot: number, now: number) => { epoch: number; due: Due | null }): ClockGame["read"] =>
    async (generation, indexes, now) => {
      const conn = await tee();
      const keys = indexes.map((index) => pda(generation, index));
      const { context, value } = await conn.getMultipleAccountsInfoAndContext(keys);
      return value.map((info, j): ClockRead => {
        if (!info || !(info.owner.equals(DELEGATION_PROGRAM_ID) || info.owner.equals(program))) return null;
        try {
          return view(keys[j], info.data, context.slot, now);
        } catch (e) {
          return e instanceof Error ? e : new Error(String(e));
        }
      });
    };
  const decode = (program: any, data: Buffer) => program.coder.accounts.decode("table", data);
  const { duel: td, burst: bb, hsigner } = ctx;
  return [
    {
      id: "trading-duel",
      config: config(td.program, duel.configPda()),
      read: reader(() => td.teeConnection(hsigner), duel.TRADING_DUEL_PROGRAM_ID, duel.tablePda, (address, data, _slot, now) => {
        const t = duel.decodeTable(address, decode(td.program, data));
        return { epoch: t.epoch, due: duelDue(t, now) };
      }),
      // `expire_start` names the Books writable only when the seats are open, and an abandoned start can have either.
      send: async (step, ref) => {
        if (step === "end_match") return td.end(hsigner, ref);
        if (step === "commit_table") return td.commitTable(hsigner, ref);
        const t = await td.readTable(hsigner, ref);
        if (!t) throw new Error("the rollup did not give the table before expire_start");
        return td.expireStart(hsigner, ref, t);
      },
    },
    {
      id: "block-burst",
      config: config(bb.program, burst.configPda()),
      read: reader(() => bb.teeConnection(hsigner), BLOCK_PUZZLE_PROGRAM_ID, burst.tablePda, (address, data, slot) => {
        const t = burst.decodeTable(address, decode(bb.program, data));
        return { epoch: t.epoch, due: burstDue(t, slot) };
      }),
      send: (step, ref) => (step === "commit_table" ? bb.commitTable(hsigner, ref) : bb.close(hsigner, ref)),
    },
  ];
}
