import type { PublicKey } from "@solana/web3.js";
import { meter } from "./credits.ts";
import { jobs } from "./job-stats.ts";
import type { Runtime } from "./runtime.ts";

export const log = (job: string, subject: string, msg: string) =>
  console.log(`${new Date().toISOString()} ${job.padEnd(7)} ${subject} ${msg}`);

/** A job still running after this no longer holds up the others; it is skipped until it finishes. */
const JOB_LIMIT_MS = Number(process.env.KEEPER_JOB_LIMIT_SECS ?? 120) * 1000;
const running = new Map<string, Promise<void>>();

/** Runs a job unless its previous run is still going; waits at most `limitMs` for it. */
export async function runJob<C>(name: string, job: (c: C) => Promise<number>, ctx: C, limitMs = JOB_LIMIT_MS, track = true) {
  if (running.has(name)) return log(name, "-", "SKIP: previous run still going");
  if (track) jobs.started(name);
  const run = meter
    .inJob(name, () => job(ctx))
    .then(() => {
      if (track) jobs.ok(name);
    })
    .catch((e) => {
      const msg = String((e as Error).message ?? e).split("\n")[0].slice(0, 300);
      if (track) jobs.fail(name, msg);
      log(name, "-", `ERROR ${msg}`);
    })
    .finally(() => running.delete(name));
  running.set(name, run);
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<"limit">((r) => (timer = setTimeout(() => r("limit"), limitMs)));
  if ((await Promise.race([run, limit])) === "limit") log(name, "-", `WARN still running after ${limitMs / 1000}s, moving on`);
  clearTimeout(timer);
}

/** Whether a job that went over its limit is still running in the background. */
export const stillRunning = () => running.size > 0;

/** Runs the jobs in order; `between` runs after each one (the fast lane's turn comes through it). */
export async function runJobs<C>(jobs: [string, (c: C) => Promise<number>][], ctx: C, between?: () => Promise<void>, limitMs = JOB_LIMIT_MS) {
  for (const [name, job] of jobs) {
    await runJob(name, job, ctx, limitMs);
    await between?.();
  }
}

const HOUR_MS = 3_600_000;
/** A transaction the chain never saw this long after it was signed never lands: its blockhash is too old. */
const NEVER_LANDS_MS = 180_000;

/** Reading costs holds up the next action no longer than this; what is left is read after it. */
export const SETTLE_MS = 5_000;
/** Costs read side by side, so one the RPC never answers holds up no other. */
const READS_AT_ONCE = 8;

/** What the log holds of one transaction: written when it is signed, and again with its cost once the chain gave it. */
export interface SpendLine {
  /** When it was signed, ms. */
  at: number;
  sig: string;
  /** The most it may cost: what counts until the cost is known. */
  atMost?: number;
  lamports?: number;
}
export interface SpendLog {
  /** Throws when the line cannot be written. */
  append(line: SpendLine): void;
  /** The readable lines from `at` to `now`, and how many are damaged. */
  since(at: number, now: number): { lines: SpendLine[]; damaged: number };
}
/** What a transaction cost; null while the RPC cannot say, "never seen" when the chain has no trace of it. */
export type CostOf = (sig: string) => Promise<number | null | "never seen">;
export type BudgetAlert = (key: string, title: string, detail: string) => Promise<unknown>;

/**
 * An action that may wait for the hourly cap: opening Tournaments, cleaning up, and small prizes, which are owed but spread
 * over the next hours while their claim window leaves time for it. `act` sends an action without it whatever was spent: refunds, cash-outs, draws, settlement and
 * everything else a Match or a Tournament needs to finish is owed to Players. It counts, and alerts above the cap.
 */
export interface Waits {
  /** The most it can cost, lamports. */
  atMost: number;
  /** The part of the cap it may use up (1: all of it). */
  upTo?: number;
  /** Owed to a Player now: it never waits, and only says what it may cost. */
  owed?: true;
}

/** What a transaction that gives no `atMost` counts as until its cost is known: the rent of the accounts it may open, and the fee. */
export const OWED_LAMPORTS = 5_000_000;

/** Closing an account that has done its job: a transaction fee; the rent comes back to whoever paid it. */
export const CLEAN_UP: Waits = { atMost: 10_000 };

/** Lamports the keeper's wallet spent in the last hour, against a cap. The log decides: nothing is remembered beside it. */
export class Budget {
  private waits?: Waits;
  constructor(
    readonly capLamports: number,
    private readonly o: { log?: SpendLog; costOf?: CostOf; alert?: BudgetAlert } = {},
  ) {}

  /** Each transaction of the last hour once: its cost, or the most it may cost while that is unknown. */
  private spends(now = Date.now()): Map<string, SpendLine> {
    const out = new Map<string, SpendLine>();
    for (const l of this.o.log?.since(now - HOUR_MS, now).lines ?? []) out.set(l.sig, { ...out.get(l.sig), ...l });
    return out;
  }
  spentLastHour(): number {
    return [...this.spends().values()].reduce((sum, l) => sum + (l.lamports ?? l.atMost ?? OWED_LAMPORTS), 0);
  }
  full(w: Waits): boolean {
    return this.spentLastHour() + w.atMost > this.capLamports * (w.upTo ?? 1);
  }

  /** Runs one action; what it sends is written down under its `waits`. */
  async during<T>(waits: Waits | undefined, fn: () => Promise<T>): Promise<T> {
    this.waits = waits;
    try {
      return await fn();
    } finally {
      this.waits = undefined;
      await this.settle();
    }
  }
  /** Before a transaction goes out. One that may wait is not sent when it cannot be written down; one owed to a Player is. */
  async sending(sig: string) {
    try {
      this.o.log?.append({ at: Date.now(), sig, atMost: this.waits?.atMost });
    } catch (e) {
      const why = `the spend log cannot be written (${firstLine(e)})`;
      await this.alert("spend-log", "The keeper cannot write down what it spends", `${why}. Openings, clean-ups and small prizes stop until it can; refunds, cash-outs and settlement go on.`);
      if (this.waits && !this.waits.owed) throw new Error(why);
    }
  }
  /** Reads the cost of every transaction that has none yet, another job's too. Never throws. */
  async settle() {
    const { log: file, costOf } = this.o;
    if (!file || !costOf) return;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error(`no answer in ${SETTLE_MS / 1000}s`));
      }, SETTLE_MS);
    });
    late.catch(() => {});
    const failed: unknown[] = [];
    try {
      const now = Date.now();
      const unknown = [...this.spends(now).values()].filter((l) => l.lamports === undefined);
      const reader = async () => {
        for (let l = unknown.shift(); l && !stopped; l = unknown.shift()) {
          try {
            const read = await Promise.race([costOf(l.sig), late]);
            // The clock alone frees nothing: it may have jumped. Only one the chain has no trace of cost nothing.
            const cost = read === "never seen" ? (now - l.at > NEVER_LANDS_MS ? 0 : null) : read;
            if (cost !== null) file.append({ at: l.at, sig: l.sig, lamports: cost });
          } catch (e) {
            failed.push(e);
          }
        }
      };
      await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    } catch (e) {
      failed.push(e);
    } finally {
      clearTimeout(timer);
    }
    if (failed.length) log("wallet", "-", `WARN what ${failed.length} transaction(s) cost is not known yet, the most each may cost counts: ${firstLine(failed[0])}`);
    try {
      const { damaged } = file.since(Date.now() - HOUR_MS, Date.now());
      if (damaged) await this.alert("spend-log-damaged", "The keeper's spend log has damaged lines", `${damaged} line(s) of the last hours cannot be read and are not counted.`);
      const spent = this.spentLastHour();
      if (spent > this.capLamports)
        await this.alert("over-cap", "The keeper spent more than its hourly cap", `${sol(spent)} SOL in the last hour, the cap is ${sol(this.capLamports)}. Refunds, cash-outs and settlement go on; openings, clean-ups and small prizes wait.`);
    } catch (e) {
      await this.alert("spend-log", "The keeper cannot read what it spent", `${firstLine(e)}. Openings, clean-ups and small prizes stop until it can; refunds, cash-outs and settlement go on.`);
    }
  }
  /** An alert that cannot be kept must not stop a refund: the job's heartbeat fails for it instead. */
  private async alert(key: string, title: string, detail: string) {
    await this.o.alert?.(key, title, detail)?.catch((e) => log("wallet", "-", `ERROR alert not kept, ${title}: ${detail} (${firstLine(e)})`));
  }
}

const sol = (lamports: number) => (lamports / 1e9).toFixed(4);
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].slice(0, 300);

/** Thrown from an action's function when the step turned out to be done already, by someone else: logged as a wait, not a failure. */
export class Raced extends Error {}

export interface Outcome {
  ok: boolean;
  detail: string;
}

/**
 * Runs one on-chain action, logging exactly one line. An action that `waits` is skipped (`budget`) when it could go over the
 * hourly cap, and nothing is sent in dry-run mode; failures are logged and returned, never thrown, so one bad Match cannot stop a pass.
 */
export async function act(rt: ActCtx, job: string, subject: string, what: string, fn: () => Promise<string | void>, waits?: Waits): Promise<Outcome> {
  if (rt.settings.dryRun) {
    log(job, subject, `DRY-RUN would ${what}`);
    return { ok: true, detail: "dry-run" };
  }
  try {
    if (waits && !waits.owed) {
      await rt.budget.settle();
      if (rt.budget.full(waits)) {
        log(job, subject, `SKIP ${what}: it waits for the hourly spend cap (${sol(rt.budget.spentLastHour())} SOL spent)`);
        return { ok: false, detail: "budget" };
      }
    }
    const sig = await rt.budget.during(waits, fn);
    log(job, subject, `DONE ${what}${sig ? ` sig=${sig}` : ""}`);
    return { ok: true, detail: sig ?? "" };
  } catch (e) {
    const msg = firstLine(e);
    if (e instanceof Raced) {
      log(job, subject, `wait: ${what} not needed, ${msg}`);
      return { ok: false, detail: "raced" };
    }
    log(job, subject, `FAIL ${what}: ${msg}`);
    return { ok: false, detail: msg };
  }
}

export type Ctx = Runtime & { budget: Budget };
/** What `act` needs: lets tests drive it without a full runtime. */
export type ActCtx = Pick<Ctx, "settings" | "budget">;

/**
 * Finalizes a Match on its game chain. The Player's page finalizes too (permissionless), and the Match reads as unsettled
 * until it lands, so a lost race fails on chain; when the Match reads as settled after a failure, that is a wait, not a failure.
 */
export async function finalizeOrRaced<S extends { publicKey: PublicKey }, A>(
  chain: { finalize(payer: S, a: A): Promise<string>; finalizeIx(caller: PublicKey, a: A): Promise<unknown | null> },
  signer: S,
  a: A,
): Promise<string> {
  try {
    return await chain.finalize(signer, a);
  } catch (e) {
    if ((await chain.finalizeIx(signer.publicKey, a).catch(() => ({}))) === null) throw new Raced("the Match was already settled by another caller");
    throw e;
  }
}
