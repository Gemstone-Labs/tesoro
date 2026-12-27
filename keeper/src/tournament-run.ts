import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PublicKey, SystemProgram, type AccountInfo, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { openTournamentIx, MAX_OPENS_PER_TX } from "../../app/src/lib/chain/core/ix.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "../../app/src/lib/chain/core/token.ts";
import { ORAO_NETWORK_STATE, oraoAnswer, oraoTreasury } from "../../app/src/lib/chain/core/orao.ts";
import { CORE_ID, shardOf } from "../../app/src/lib/chain/core/pdas.ts";
import { readCore, type CoreConfig } from "../../app/src/lib/chain/core/state.ts";
import { tournamentsToOpen } from "../../app/src/lib/chain/core/tournament.ts";
import type { Rpc } from "../../app/src/server/history/rpc.ts";
import { indexTournament, keepSealedRecords, tournamentScan, type TournamentChain } from "../../app/src/server/tournament/history.ts";
import {
  askMagicblockIx,
  askOraoIx,
  closeRecordIx,
  closeShardIx,
  closeTournamentIx,
  commitOraoIx,
  drawFromOraoIx,
  finishSealIx,
  paySmallIxs,
  requestDrawIx,
  resolveBigIx,
  rollOverIx,
  SEAL_BATCH,
  sealIx,
} from "../../app/src/lib/chain/core/tournament-ix.ts";
import {
  claimUntil,
  readShards,
  readTournaments,
  recordFilters,
  reviewUntil,
  sealFrom,
  smallIsDone,
  stageAtLeast,
  scannedTxpRecords,
  accountAuthority,
  type TournamentStage,
  type TournamentState,
  type TxpRecordState,
  type TxpShardState,
} from "../../app/src/lib/chain/core/tournament-state.ts";
import { programErrorName } from "../../app/src/lib/chain/program-errors.ts";
import { verifyRecords, recomputeDraw, type DrawnPrize } from "../../app/src/lib/tournament/draw-check.ts";
import { drawWindow, type DrawWindow } from "../../app/src/lib/tournament/rules.ts";
import { CLEAN_UP, act, log, type Ctx, type Waits } from "./act.ts";
import type { KeeperConnection } from "./runtime.ts";
import { fits, sendIxs } from "./send.ts";

/**
 * The Tournament run (spec "Keeper", ticket 07): open, seal, draw after review, resolve, pay small prizes, roll over, close.
 * Stateless: every step is planned from the chain as it reads now, so a restart in the middle of any step plans the same step
 * again, and the chain refuses whatever already happened. Every step is permissionless (anyone can run the same code; the keeper
 * is a convenience, not a trust point). The only thing kept between runs is which windows an `ask_orao` was already tried in, so
 * a failing ask is not repeated inside its window; losing it costs at most one more failed simulation.
 */

/** The only place a real run happens: its one instance is the only writer of the run's files. */
export const TOURNAMENT_UNIT = "tesoro-tournament-run.service";

// ---- Open ---------------------------------------------------------------------------------------------------------

/** The Tournament numbers still to open now, oldest first: the one that sells is the one that must exist. */
export function missedTournaments(core: Awaited<ReturnType<typeof readCore>>, now: number): bigint[] {
  if (!core.config) return [];
  return tournamentsToOpen(core.tournament, core.config, now, "sells");
}

// ---- The draw step (backup-vrf-design.md "Keeper") ----------------------------------------------------------------

/** A MagicBlock request is made only with this much of its window left (`MAGICBLOCK_ASK_MARGIN_SECS` in the program). */
export const MAGICBLOCK_ASK_MARGIN_SECS = 30n;

/** What the keeper signs as the most a provider may take from it per request. */
export interface DrawLimits {
  /** MagicBlock's base-layer queue charges 500,000 lamports (800,000 at high priority). */
  magicblockMaxLamports: bigint;
  /** ORAO charges its fee plus the request account's rent: 2,758,275 lamports while unanswered on mainnet. */
  oraoMaxLamports: bigint;
}

export function drawLimits(env: NodeJS.ProcessEnv = process.env): DrawLimits {
  return {
    magicblockMaxLamports: BigInt(env.KEEPER_DRAW_MAGICBLOCK_MAX_LAMPORTS ?? 1_000_000),
    oraoMaxLamports: BigInt(env.KEEPER_DRAW_ORAO_MAX_LAMPORTS ?? 3_000_000),
  };
}

export type DrawStep =
  | { do: "draw_from_orao"; request: PublicKey }
  | { do: "ask_magicblock"; window: bigint; latestOrao: PublicKey | null }
  | { do: "commit_orao"; window: bigint; latestOrao: PublicKey | null }
  | { do: "ask_orao"; window: bigint; request: PublicKey }
  /** `failing`: this window's ask failed, so the run fails until a later one works. */
  | { do: "wait"; why: string; failing?: true };

export interface DrawInputs {
  t: Pick<TournamentState, "n" | "stage" | "backup" | "drawFrom" | "req">;
  now: number;
  /** The latest ORAO candidate's request account, as read now (null when it does not exist). */
  oraoRequest: Pick<AccountInfo<Uint8Array>, "owner" | "data"> | null;
  /** True when an `ask_orao` was already tried for this Tournament in `window`. */
  triedAsk: (window: bigint) => boolean;
}

/** The window the draw is in now. */
export const currentWindow = (t: DrawInputs["t"], now: number): DrawWindow | null => drawWindow(BigInt(now - t.drawFrom), t.backup);

/**
 * The next draw step of a Drawing Tournament, from chain state only: (1) consume a valid ORAO answer to the latest candidate;
 * (2) the current window's request, if nobody asked in it (MagicBlock only with 30 s or more left; ORAO by committing the seed,
 * then creating ORAO's request); (3) `ask_orao` for a candidate committed in the current window whose request account is
 * still empty, once per window; never a late `ask_orao` (the next window's request is preferred); (4) otherwise wait.
 */
export function drawStep(i: DrawInputs): DrawStep {
  const { t, now } = i;
  if (t.stage !== "drawing") return { do: "wait", why: `stage ${t.stage}` };
  const pendingOrao = t.req.asked === "orao" && t.req.pending;
  if (pendingOrao && oraoAnswer(i.oraoRequest, t.req.oraoSeed)) return { do: "draw_from_orao", request: t.req.oraoRequest };
  const w = currentWindow(t, now);
  if (!w) return { do: "wait", why: "the draw has not started" };
  const latestOrao = pendingOrao ? t.req.oraoRequest : null;
  const askedHere = t.req.asked !== "nobody" && t.req.window === w.index;
  if (!askedHere) {
    if (w.provider === "orao") return { do: "commit_orao", window: w.index, latestOrao };
    const left = BigInt(t.drawFrom) + w.end - BigInt(now);
    if (left >= MAGICBLOCK_ASK_MARGIN_SECS) return { do: "ask_magicblock", window: w.index, latestOrao };
    return { do: "wait", why: `window ${w.index} has ${left} s left, under the ${MAGICBLOCK_ASK_MARGIN_SECS} s a MagicBlock ask needs`, failing: true };
  }
  if (t.req.asked === "orao" && t.req.pending && !i.oraoRequest && !i.triedAsk(w.index)) return { do: "ask_orao", window: w.index, request: t.req.oraoRequest };
  if (t.req.asked === "orao" && t.req.pending && !i.oraoRequest) return { do: "wait", why: `window ${w.index}'s ORAO request was never created; waiting for the next window`, failing: true };
  return { do: "wait", why: `window ${w.index} asked ${t.req.asked === "orao" ? "ORAO" : "MagicBlock"}; waiting for the answer` };
}

/** Which windows an `ask_orao` was tried in, per Tournament. */
export interface AskMemo {
  tried(n: bigint, window: bigint): boolean;
  mark(n: bigint, window: bigint): void;
}

export function memoryAskMemo(): AskMemo {
  const seen = new Set<string>();
  return { tried: (n, w) => seen.has(`${n}:${w}`), mark: (n, w) => void seen.add(`${n}:${w}`) };
}

/** Keeps the latest window per Tournament in a file (the keeper's state dir), so a restart does not repeat a failed ask. */
export function fileAskMemo(path: string): AskMemo {
  const read = (): Record<string, string> => {
    try {
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    } catch (e) {
      log("tournament", "asks", `the ask memo ${path} is unreadable (${firstLine(e)}); starting it afresh`);
      return {};
    }
  };
  return {
    tried: (n, w) => read()[n.toString()] === w.toString(),
    mark(n, w) {
      const v = read();
      v[n.toString()] = w.toString();
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(v));
    },
  };
}

// ---- Planning a Tournament ------------------------------------------------------------------------------------------

/** A small prize due, with the sealed record its point falls on. */
export interface SmallPrize {
  prize: number;
  record: TxpRecordState;
}

export type Step =
  | { do: "wait"; why: string; failing?: true }
  | { do: "done" }
  | { do: "seal"; records: TxpRecordState[] }
  | { do: "finish_seal" }
  | { do: "request_draw" }
  | DrawStep
  | { do: "resolve_big"; prizes: { prize: number; record: PublicKey | null }[] }
  /** `uncovered`: how many more unpaid small prizes fall on a TXP record the list came back without. */
  | { do: "pay_small"; prizes: SmallPrize[]; uncovered: number }
  | { do: "roll_over" }
  | { do: "close_tournament" }
  | { do: "close_records"; records: TxpRecordState[] }
  | { do: "close_shards"; shards: TxpShardState[] };

export interface TournamentView {
  t: TournamentState;
  /** Tournament `n − 1`'s stage (null for Tournament 1). */
  previous: TournamentStage | null;
  now: number;
  /** Every TXP record of the Tournament (read only when the stage needs them). */
  records: () => Promise<TxpRecordState[]>;
  shards: () => Promise<(TxpShardState | null)[]>;
  oraoRequest: () => Promise<Pick<AccountInfo<Uint8Array>, "owner" | "data"> | null>;
  triedAsk: (window: bigint) => boolean;
  /** Whether the history keeps a copy of the sealed records ("check the draw" needs them once they are closed). */
  recordsKept: () => Promise<boolean>;
}

const programId = CORE_ID.toBytes();

/** Big prizes still to resolve, in order, each with the record its point falls on (null for a prize with no money). */
export function bigsToResolve(t: Pick<TournamentState, "bigResolved" | "plan">, drawn: DrawnPrize[]): { prize: number; record: PublicKey | null }[] {
  const out: { prize: number; record: PublicKey | null }[] = [];
  for (let prize = t.bigResolved; prize <= t.plan.bigCount; prize++) {
    const p = drawn.find((d) => d.kind !== "small" && d.arg === prize);
    out.push({ prize, record: p?.record ? new PublicKey(p.record.address) : null });
  }
  return out;
}

/** The next step for one Tournament. */
export async function planTournament(v: TournamentView): Promise<Step> {
  const { t, now } = v;
  switch (t.stage) {
    case "running": {
      if (now < sealFrom(t)) return { do: "wait", why: `takes TXP until ${iso(sealFrom(t))}` };
      const unsealed = (await v.records()).filter((r) => !r.sealed);
      return unsealed.length ? { do: "seal", records: unsealed } : { do: "finish_seal" };
    }
    case "sealed": {
      if (now < reviewUntil(t)) return { do: "wait", why: `in review until ${iso(reviewUntil(t))}` };
      if (t.n > 1n && (!v.previous || !stageAtLeast(v.previous, "drawing"))) return { do: "wait", why: `Tournament ${t.n - 1n} draws first` };
      return { do: "request_draw" };
    }
    case "drawing":
      return drawStep({ t, now, oraoRequest: t.req.asked === "orao" && t.req.pending ? await v.oraoRequest() : null, triedAsk: v.triedAsk });
    case "drawn": {
      const records = await v.records();
      const drawn = await recomputeDraw({ programId, n: t.n, randomness: t.randomness, totalTxp: t.totalTxp, plan: t.plan }, records.map(sealed));
      if (t.bigResolved <= t.plan.bigCount) return { do: "resolve_big", prizes: bigsToResolve(t, drawn) };
      if (now >= claimUntil(t)) return { do: "roll_over" };
      const byAddress = new Map(records.map((r) => [r.address.toBase58(), r]));
      const unpaid = drawn.filter((d) => d.kind === "small" && !smallIsDone(t, d.arg));
      const prizes = unpaid.filter((d) => d.record).map((d) => ({ prize: d.arg, record: byAddress.get(d.record!.address)! }));
      const uncovered = unpaid.length - prizes.length;
      if (prizes.length) return { do: "pay_small", prizes, uncovered };
      if (uncovered) return { do: "wait", why: `${uncovered} small prize(s) unpaid: the ${records.length} TXP record(s) read do not include their winners'`, failing: true };
      return { do: "wait", why: `big prizes are claimed until ${iso(claimUntil(t))}` };
    }
    case "rolledOver":
      return { do: "close_tournament" };
    case "closed": {
      const shards = (await v.shards()).filter((s): s is TxpShardState => s !== null);
      if (!shards.length) return { do: "done" };
      const records = await v.records();
      if (!records.length) return { do: "close_shards", shards };
      if (!(await v.recordsKept())) return { do: "wait", why: "its records close once the history keeps a copy of them" };
      return { do: "close_records", records };
    }
  }
}

const sealed = (r: TxpRecordState) => ({ address: r.address.toBase58(), account: r.account.toBase58(), txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded });
const iso = (s: number) => new Date(s * 1000).toISOString();

// ---- Running it ------------------------------------------------------------------------------------------------------

export interface TournamentDeps {
  read(): Promise<Awaited<ReturnType<typeof readCore>>>;
  tournaments(ns: bigint[]): Promise<(TournamentState | null)[]>;
  records(n: bigint): Promise<TxpRecordState[]>;
  shards(n: bigint): Promise<(TxpShardState | null)[]>;
  infos(keys: PublicKey[]): Promise<(AccountInfo<Uint8Array> | null)[]>;
  send(ixs: TransactionInstruction[], units: number): Promise<string>;
  memo: AskMemo;
  limits: DrawLimits;
  /** One alert per key and day (the founders' mail): true once it is saved to be posted, false when no mail is set up. Throws when it could not be saved. */
  alert(key: string, title: string, detail: string): Promise<boolean>;
  /** The Tournament history (migration 0031); absent without a database, and then no record is ever closed. */
  history?: TournamentHistory;
}

/** The keeper's side of the Tournament history (app/src/server/tournament/history.ts). */
export interface TournamentHistory {
  /** How many sealed records are kept (null: none yet). */
  kept(n: bigint): Promise<number | null>;
  keep(n: bigint, records: TxpRecordState[]): Promise<number>;
  /** Stores the events of the Tournament's transactions not read yet; `finished` marks it done. */
  index(n: bigint, finished: boolean): Promise<number>;
  /** Whether the Tournament is indexed to its end. */
  done(n: bigint): Promise<boolean>;
}

type Reader = Pick<Connection, "getMultipleAccountsInfo" | "getProgramAccounts">;

export const realTournamentDeps = (ctx: Ctx, extra: Pick<TournamentDeps, "memo" | "limits" | "alert" | "history">): TournamentDeps => {
  const conn = ctx.conn as unknown as Reader;
  return {
    read: () => readCore(conn),
    tournaments: (ns) => readTournaments(conn, ns),
    records: (n) => scanRecords(conn, n),
    shards: (n) => readShards(conn, n),
    infos: (keys) => conn.getMultipleAccountsInfo(keys, "confirmed"),
    // The keeper's connection shares list reads for 5 s; a step changes what the next one lists.
    send: (ixs, units) => sendIxs(ctx.conn, ctx.payer, ixs, { units }).finally(() => (ctx.conn as KeeperConnection).forgetLists?.()),
    ...extra,
  };
};

/** The history over the keeper's connection and the history database. */
export function realTournamentHistory(conn: Pick<Connection, "getSignaturesForAddress" | "getTransaction">, rpc: Rpc, warn: (m: string) => void): TournamentHistory {
  const chain: TournamentChain = {
    async signatures(address, until) {
      const out: string[] = [];
      let before: string | undefined;
      for (;;) {
        const page = await conn.getSignaturesForAddress(address, { before, until: until ?? undefined, limit: 1000 }, "finalized");
        out.push(...page.map((s) => s.signature));
        if (page.length < 1000) return out;
        before = page[page.length - 1].signature;
      }
    },
    async transaction(signature) {
      const tx = await conn.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "finalized" });
      return tx && { slot: tx.slot, blockTime: tx.blockTime ?? null, err: tx.meta?.err ?? null, logs: tx.meta?.logMessages ?? [] };
    },
  };
  return {
    kept: async (n) => (await tournamentScan(rpc, n)).records,
    keep: (n, records) => keepSealedRecords(rpc, n, records),
    index: (n, finished) => indexTournament(chain, rpc, n, { finished, warn }),
    done: async (n) => (await tournamentScan(rpc, n)).done,
  };
}

/** Every TXP record of Tournament `n`, listed by discriminator and `n` (the keeper's connection pages it: runtime.ts `newConnection`). */
export async function scanRecords(conn: Pick<Connection, "getProgramAccounts">, n: bigint): Promise<TxpRecordState[]> {
  const rows = await conn.getProgramAccounts(CORE_ID, { commitment: "confirmed", filters: recordFilters(n) });
  return scannedTxpRecords(rows, n);
}

/** The wallet (authority) of each TesoroAccount, read in batches of 100. */
async function walletsOf(d: TournamentDeps, accounts: PublicKey[]): Promise<Map<string, PublicKey>> {
  const out = new Map<string, PublicKey>();
  const unique = [...new Map(accounts.map((a) => [a.toBase58(), a])).values()];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const infos = await d.infos(chunk);
    infos.forEach((info, j) => {
      if (info) out.set(chunk[j].toBase58(), accountAuthority(info.data));
    });
  }
  return out;
}

/** Compute units a transaction of `count` such instructions gets. */
const UNITS: Record<string, [number, number]> = {
  seal: [20_000, 6_000],
  resolve_big: [10_000, 12_000],
  // About 44,000 for a wallet without a USDO account, plus 3,000 per extra try its address takes: the same on every retry.
  pay_small: [10_000, 150_000],
  close_record: [5_000, 8_000],
  close_shard: [5_000, 8_000],
};
const unitsFor = (kind: string, count: number) => Math.min(1_400_000, UNITS[kind][0] + UNITS[kind][1] * count);

/** Packs instruction groups into as few transactions as fit (size, accounts and compute). */
export function pack(payer: PublicKey, kind: string, groups: TransactionInstruction[][], maxPerTx = 64): { ixs: TransactionInstruction[]; count: number }[] {
  const out: { ixs: TransactionInstruction[]; count: number }[] = [];
  let cur: TransactionInstruction[] = [];
  let count = 0;
  for (const g of groups) {
    const next = [...cur, ...g];
    if (count > 0 && (count >= maxPerTx || !fits(payer, next, { units: unitsFor(kind, count + 1) }))) {
      out.push({ ixs: cur, count });
      cur = [...g];
      count = 1;
    } else {
      cur = next;
      count += 1;
    }
  }
  if (count) out.push({ ixs: cur, count });
  return out;
}

/** Records split into `seal` batches: as many as one transaction holds with their shards, at most `SEAL_BATCH`. */
export function sealBatches(payer: PublicKey, n: bigint, records: TxpRecordState[]): TxpRecordState[][] {
  const out: TxpRecordState[][] = [];
  let cur: TxpRecordState[] = [];
  for (const r of records) {
    const next = [...cur, r];
    if (cur.length && (next.length > SEAL_BATCH || !fits(payer, [sealIx(n, next, shardOf)], { units: unitsFor("seal", next.length) }))) {
      out.push(cur);
      cur = [r];
    } else cur = next;
  }
  if (cur.length) out.push(cur);
  return out;
}

type RunCtx = Pick<Ctx, "settings" | "budget" | "conn" | "payer" | "now">;

/** Most steps one Tournament takes in one run (each step re-reads the chain). */
const MAX_STEPS = 40;

/**
 * Runs the Tournament run once: opens what is due, then takes every Tournament as far as it goes now. Returns transactions
 * sent; throws at the end when a Tournament stopped short, unless it waits for the spend cap or only a winner can move it on (`StepResult.planned`).
 */
export async function tournamentRun(ctx: RunCtx, d: TournamentDeps): Promise<number> {
  const core = await d.read();
  if (!core.config) {
    log("tournament", "-", "tesoro_core has no Config on this cluster: nothing to do");
    return 0;
  }
  const failed = new Set<bigint>();
  let sent = await openDue(ctx, d, core, failed);
  const latest = (await d.read()).config?.latestTournament ?? 0n;
  const all = Array.from({ length: Number(latest) }, (_, i) => BigInt(i + 1));
  const states = await d.tournaments(all);
  const history = ctx.settings.dryRun ? undefined : d.history;
  const fail = (n: bigint, what: string, e: unknown) => {
    failed.add(n);
    log("tournament", `n=${n}`, `FAIL ${what}: ${firstLine(e)}`);
  };
  // Each Tournament goes as far as it can on its own: the chain alone decides its steps, so neither a history that does not
  // answer nor another Tournament's failure holds up a draw or a prize.
  for (const t of states) {
    if (!t) continue;
    try {
      if (history && (await history.done(t.n))) continue;
    } catch (e) {
      fail(t.n, "reading the history", e);
    }
    if (history) await keepRecords(d, history, t);
    try {
      const r = await advance(ctx, d, core.config, t);
      sent += r.sent;
      if (!r.ok) failed.add(t.n);
    } catch (e) {
      fail(t.n, "this run", e);
    }
    if (history) await indexHistory(d, history, t.n);
  }
  // The run still fails, after everything it could do, so its heartbeat reports it.
  if (failed.size) throw new Error(`${sent} transaction(s) sent, but Tournament(s) ${[...failed].join(", ")} failed: see the log`);
  return sent;
}

/** A drawn Tournament's sealed records go to the history once: they never change after the draw. */
async function keepRecords(d: TournamentDeps, history: TournamentHistory, t: TournamentState) {
  if (!stageAtLeast(t.stage, "drawn")) return;
  try {
    if ((await history.kept(t.n)) !== null) return;
    const records = await d.records(t.n);
    // Only a copy that makes the whole line counts as kept: the records close once it does, and "check the draw" reads it.
    const line = records.map((r) => ({ address: r.address.toBase58(), account: r.account.toBase58(), txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded }));
    const { whole, verified } = await verifyRecords(line, t);
    if (!whole) {
      log("tournament", `n=${t.n}`, `FAIL keeping the sealed records: the ${records.length} read do not lay out 0..${t.totalTxp} TXP; trying again next run`);
      return;
    }
    if (!verified) {
      log("tournament", `n=${t.n}`, "FAIL keeping the sealed records: the fingerprint differs from the Tournament’s; trying again next run");
      return;
    }
    log("tournament", `n=${t.n}`, `history keeps ${await history.keep(t.n, records)} sealed record(s)`);
  } catch (e) {
    log("tournament", `n=${t.n}`, `FAIL keeping the sealed records: ${firstLine(e)}`);
  }
}

/** Reads the Tournament's new transactions into the history; finished once closed with every shard closed. */
async function indexHistory(d: TournamentDeps, history: TournamentHistory, n: bigint) {
  try {
    const [t] = await d.tournaments([n]);
    const finished = t?.stage === "closed" && (await d.shards(n)).every((s) => s === null);
    const added = await history.index(n, finished);
    if (added || finished) log("tournament", `n=${n}`, `history: ${added} new event(s)${finished ? ", finished" : ""}`);
  } catch (e) {
    log("tournament", `n=${n}`, `FAIL history: ${firstLine(e)}`);
  }
}

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].slice(0, 300);

/** The most opening one Tournament takes from the keeper: the rent of its accounts and Pool (about 0.0035 SOL), and the fee. */
export const OPEN_LAMPORTS = 5_000_000;
/** The most paying one small prize takes: the rent of the winner's USDO account, and the fee. */
export const PRIZE_LAMPORTS = 2_039_280 + 10_000;
/** Small prizes leave the rest of the cap to the next Tournament's opening. */
export const PAYOUT_SHARE = 0.8;
/** Hours kept free at the end of a claim window for what the count below cannot know: refunds using up the cap, a keeper that is down. */
const SPARE_HOURS = 3;

/**
 * Whether `prizes` small prizes may still wait for the hourly cap with `secsLeft` until they go to the Rollover. The cap needs
 * a number of hours to pay them all, each to a new winner; from the moment only those and `SPARE_HOURS` are left, waiting could cost a
 * winner their prize, so they are paid whatever was spent.
 */
export function mayWaitForCap(prizes: number, secsLeft: number, capLamports: number): boolean {
  const perHour = Math.max(1, Math.floor((capLamports * PAYOUT_SHARE) / PRIZE_LAMPORTS));
  return secsLeft > (Math.ceil(prizes / perHour) + SPARE_HOURS) * 3_600;
}

/** Opens every Tournament that is due (at most `MAX_OPENS_PER_TX` per transaction); those that did not open go into `failed`. */
async function openDue(ctx: RunCtx, d: Pick<TournamentDeps, "send">, core: Awaited<ReturnType<typeof readCore>>, failed: Set<bigint>): Promise<number> {
  const due = missedTournaments(core, ctx.now);
  let sent = 0;
  for (let i = 0; i < due.length; i += MAX_OPENS_PER_TX) {
    const chunk = due.slice(i, i + MAX_OPENS_PER_TX);
    const r = await act(ctx, "tournament", `n=${chunk.join(",")}`, `open_tournament x${chunk.length}`, () => d.send(chunk.map((n) => openTournamentIx(n, ctx.payer.publicKey, core.config!)), 100_000 + 100_000 * chunk.length), {
      atMost: OPEN_LAMPORTS * chunk.length,
    });
    if (!r.ok) {
      for (const n of due.slice(i)) failed.add(n);
      break;
    }
    sent += +(r.detail !== "dry-run");
  }
  return sent;
}

interface StepResult {
  /** False stops this Tournament for this run. */
  ok: boolean;
  sent: number;
  /** The stop does not fail the run: it waits for the hourly cap, or only a winner can move it on and the founders are alerted. */
  planned?: boolean;
}

/** Takes one Tournament step by step until it waits, is done, or a step fails (`ok` false). */
async function advance(ctx: RunCtx, d: TournamentDeps, config: CoreConfig, first: TournamentState): Promise<{ ok: boolean; sent: number }> {
  let t: TournamentState | null = first;
  let sent = 0;
  for (let i = 0; i < MAX_STEPS && t; i++) {
    const cur: TournamentState = t;
    const n = cur.n;
    const [prev] = n > 1n ? await d.tournaments([n - 1n]) : [null];
    const step = await planTournament({
      t: cur,
      previous: prev?.stage ?? null,
      now: ctx.now,
      records: () => d.records(n),
      shards: () => d.shards(n),
      oraoRequest: async () => (await d.infos([cur.req.oraoRequest]))[0],
      triedAsk: (w) => d.memo.tried(n, w),
      recordsKept: async () => !!d.history && (await d.history.kept(n)) !== null,
    });
    if (step.do === "done") return { ok: true, sent };
    if (step.do === "wait") {
      log("tournament", `n=${n}`, `wait: ${step.why}`);
      return { ok: !("failing" in step), sent };
    }
    const r = await runStep(ctx, d, config, cur, step);
    sent += r.sent;
    if (!r.ok) return { ok: r.planned === true, sent };
    if (ctx.settings.dryRun) break;
    [t] = await d.tournaments([n]);
  }
  return { ok: true, sent };
}

/** Sends one step's transactions. */
async function runStep(ctx: RunCtx, d: TournamentDeps, config: CoreConfig, t: TournamentState, step: Exclude<Step, { do: "wait" } | { do: "done" }>): Promise<StepResult> {
  const n = t.n;
  const subject = `n=${n}`;
  const payer = ctx.payer.publicKey;
  const one = async (what: string, ixs: TransactionInstruction[], units: number, waits?: Waits): Promise<StepResult> => {
    const r = await act(ctx, "tournament", subject, what, () => d.send(ixs, units), waits);
    return { ok: r.ok, sent: +(r.ok && r.detail !== "dry-run"), planned: r.detail === "budget" };
  };
  const many = async (kind: string, groups: TransactionInstruction[][], what: (count: number) => string, waits?: Waits): Promise<StepResult> => {
    let sent = 0;
    for (const tx of pack(payer, kind, groups)) {
      const r = await one(what(tx.count), tx.ixs, unitsFor(kind, tx.count), waits);
      sent += r.sent;
      if (!r.ok) return { ...r, sent };
    }
    return { ok: true, sent };
  };
  // A draw ask that fails alerts once per window; the draw waits for the next window meanwhile.
  const askFailed = async (window: bigint, r: StepResult, what: string) => {
    if (!r.ok && !ctx.settings.dryRun) await d.alert(`draw-ask:${n}:${window}`, `Tournament ${n}: a draw ask failed`, `Window ${window}: ${what}. The keeper tries again in the next window.`);
    return r;
  };
  switch (step.do) {
    case "seal": {
      let sent = 0;
      for (const batch of sealBatches(payer, n, step.records)) {
        const r = await one(`seal ${batch.length} of ${step.records.length} record(s)`, [sealIx(n, batch, shardOf)], unitsFor("seal", batch.length));
        sent += r.sent;
        if (!r.ok) return { ok: false, sent };
      }
      return { ok: true, sent };
    }
    case "finish_seal":
      // It derives the 16 shard addresses: 57 bump tries at worst over Tournaments 1 to 2,000 (~86,000 CU).
      return one("finish_seal", [finishSealIx(n)], 200_000);
    case "request_draw":
      // Alone: an ask in the same transaction would roll the freeze back if the provider refused it.
      return one("request_draw", [requestDrawIx(n)], 80_000);
    case "ask_magicblock": {
      const r = await one(`ask_magicblock window ${step.window}`, [askMagicblockIx(n, payer, d.limits.magicblockMaxLamports, step.latestOrao)], 120_000);
      return askFailed(step.window, r, `ask_magicblock failed (see the keeper log; a fee over ${d.limits.magicblockMaxLamports} lamports fails as FeeTooHigh)`);
    }
    case "commit_orao":
      return askFailed(step.window, await one(`commit_orao window ${step.window}`, [commitOraoIx(n, step.latestOrao)], 40_000), "commit_orao failed (see the keeper log)");
    case "ask_orao": {
      const [state] = await d.infos([ORAO_NETWORK_STATE]);
      const treasury = oraoTreasury(state);
      // Once per window, whatever happens: a failed ask waits for the next window's request.
      if (!ctx.settings.dryRun) d.memo.mark(n, step.window);
      if (!treasury) {
        await d.alert(`draw-ask-orao:${n}:${step.window}`, `Tournament ${n}: ORAO's network state is unreadable`, `ask_orao for window ${step.window} was not sent: ${ORAO_NETWORK_STATE.toBase58()} is missing or not ORAO's. The draw moves to the next window.`);
        return { ok: false, sent: 0 };
      }
      const r = await one(`ask_orao window ${step.window}`, [askOraoIx(n, payer, step.request, treasury, d.limits.oraoMaxLamports)], 80_000);
      if (!r.ok && !ctx.settings.dryRun)
        await d.alert(`draw-ask-orao:${n}:${step.window}`, `Tournament ${n}: the ORAO ask failed`, `ask_orao for window ${step.window} failed (see the keeper log; a fee over ${d.limits.oraoMaxLamports} lamports fails as FeeTooHigh). The keeper waits for the next window's request.`);
      return r;
    }
    case "draw_from_orao":
      return one("draw_from_orao", [drawFromOraoIx(n, step.request)], 60_000);
    case "resolve_big":
      return many(
        "resolve_big",
        step.prizes.map((p) => [resolveBigIx(n, p.prize, p.record)]),
        (c) => `resolve_big x${c}`,
      );
    case "pay_small":
      return paySmall(ctx, d, config, t, step.prizes, step.uncovered);
    case "roll_over": {
      const unpaid = Array.from({ length: t.plan.smallCount }, (_, prize) => prize).filter((prize) => !smallIsDone(t, prize));
      if (unpaid.length) {
        const detail = `${prizesText(unpaid, t.plan.smallPrize)} were still unpaid when the claim window ended, and go to the Rollover.`;
        log("tournament", subject, `UNPAID ${detail}`);
        // Before the rollover: afterwards no run looks at these prizes again, so an alert not saved by then would be lost.
        if (!ctx.settings.dryRun) await d.alert(`unpaid-rolled-over:${n}`, `Tournament ${n}: unpaid small prizes go to the Rollover`, detail);
      }
      return one("roll_over", [rollOverIx(n)], 60_000);
    }
    case "close_tournament":
      return one("close_tournament", [closeTournamentIx(n, t.payer)], 60_000, CLEAN_UP);
    case "close_records":
      return many("close_record", step.records.map((r) => [closeRecordIx(n, r.address, r.payer)]), (c) => `close_record x${c}`, CLEAN_UP);
    case "close_shards":
      return many("close_shard", step.shards.map((s) => [closeShardIx(n, s.index, s.payer)]), (c) => `close_shard x${c}`, CLEAN_UP);
  }
}

const ACCOUNT_GIVEN_AWAY = "the winner's USDO account belongs to another wallet";
/** Refusals only the winner can correct, by `refusalOf`'s name. Every other refusal is the keeper's or a program's fault. */
const WINNER_CAN_FIX: ReadonlySet<string> = new Set([ACCOUNT_GIVEN_AWAY]);

/**
 * Pays the small prizes due, several to a transaction. When a program refuses a transaction its prizes go out one by one: core
 * pays only into a USDO account its wallet still owns, and a winner can give theirs away, which must hold up nobody else's.
 * Anything else that fails (the RPC, a lost blockhash, the spend cap) says nothing about a prize and ends this run's payments.
 * The next run tries every unpaid prize again. Each refused prize is logged with its amount and reason, and alerted once a day.
 * Prizes the hourly cap holds back are alerted and go out in the next hours, at the latest near the end of the claim window
 * (`mayWaitForCap`). Every other prize left unpaid fails the run, with
 * one exception: a refusal only the winner can correct (`WINNER_CAN_FIX`), once
 * alerted. One winner must not hold the monitor on "failed", hiding other failures, for a claim window.
 */
async function paySmall(ctx: RunCtx, d: TournamentDeps, config: CoreConfig, t: TournamentState, prizes: SmallPrize[], uncovered: number): Promise<StepResult> {
  const n = t.n;
  const subject = `n=${n}`;
  const payer = ctx.payer.publicKey;
  const wallets = await walletsOf(d, prizes.map((p) => p.record.account));
  const walletOf = (p: SmallPrize) => wallets.get(p.record.account.toBase58()) ?? PublicKey.default;
  const groups = prizes.map((p) => paySmallIxs({ n, prize: p.prize, record: p.record.address, account: p.record.account, wallet: walletOf(p), excluded: p.record.excluded, usdoMint: config.usdoMint, payer }));
  const canWait = mayWaitForCap(prizes.length, claimUntil(t) - ctx.now, ctx.budget.capLamports);
  let sent = 0;
  let paid = 0;
  /** Why the payments stopped before the last prize; null while they go on. */
  let stopped: string | null = null;
  const refused: { prize: SmallPrize; why: string }[] = [];
  /** Sends one transaction; returns the reason when a program refused it. */
  const pay = async (ixs: TransactionInstruction[], count: number): Promise<string | null> => {
    let why: string | null = null;
    const r = await act(ctx, "tournament", subject, `pay_small x${count} (${prizes.length} due)`, () =>
      d.send(ixs, unitsFor("pay_small", count)).catch((e) => {
        why = refusalOf(e);
        throw e;
      }),
      canWait ? { atMost: PRIZE_LAMPORTS * count, upTo: PAYOUT_SHARE } : { atMost: PRIZE_LAMPORTS * count, owed: true },
    );
    sent += +(r.ok && r.detail !== "dry-run");
    if (r.ok) paid += count;
    else if (why === null) stopped = r.detail;
    return why;
  };
  let next = 0;
  for (const tx of pack(payer, "pay_small", groups)) {
    const from = next;
    next += tx.count;
    const why = await pay(tx.ixs, tx.count);
    if (why !== null && tx.count === 1) refused.push({ prize: prizes[from], why });
    else if (why !== null)
      for (let i = from; i < next && stopped === null; i++) {
        const alone = await pay(groups[i], 1);
        if (alone !== null) refused.push({ prize: prizes[i], why: alone });
      }
    if (stopped !== null) break;
  }
  const each = t.plan.smallPrize;
  for (const r of refused) log("tournament", subject, `UNPAID small prize ${r.prize.prize}: ${usdoText(each)} USDO to ${walletOf(r.prize).toBase58()}, refused: ${r.why}`);
  const waiting = prizes.length - paid - refused.length;
  if (waiting) log("tournament", subject, `UNPAID ${waiting} small prize(s), ${usdoText(each * BigInt(waiting))} USDO, wait for the next run: ${stopped}`);
  if (uncovered) log("tournament", subject, `UNPAID ${uncovered} small prize(s): the TXP records read do not include their winners'`);
  if (stopped === "budget") {
    await d.alert(
      `payouts-capped:${n}`,
      `Tournament ${n}: the small prizes are paid over the next hours`,
      `${waiting} small prize(s), ${usdoText(each * BigInt(waiting))} USDO, are still due. A new winner costs the keeper about 0.002 SOL of rent, so the hourly spend cap (${ctx.budget.capLamports / 1e9} SOL) spreads them. The keeper pays the rest every hour, and what is left near the end of the claim window (${iso(claimUntil(t))}) whatever was spent; a higher KEEPER_MAX_SOL_PER_HOUR pays them sooner.`,
    );
  }
  let planned = !uncovered && (stopped === null || stopped === "budget") && refused.every((r) => WINNER_CAN_FIX.has(r.why));
  if (refused.length) {
    const reasons = [...new Set(refused.map((r) => r.why))].join("; ");
    const alerted = await d.alert(`unpaid-small:${n}`, `Tournament ${n}: ${refused.length} small prize(s) refused`, `${prizesText(refused.map((r) => r.prize.prize), each)} cannot be paid: ${reasons}. The keeper tries again every run until ${iso(claimUntil(t))}; then they go to the Rollover. The wallets are in the keeper log.`);
    planned &&= alerted;
  }
  return { ok: paid === prizes.length, sent, planned };
}

/**
 * Why a program refused the transaction; null when nothing refused it, so a later try may go through unchanged. The System
 * program refuses only when the keeper's wallet is short of SOL, which is no prize's doing either.
 */
export function refusalOf(e: unknown): string | null {
  const logs = (e as { logs?: unknown } | null)?.logs;
  const text = [String((e as Error)?.message ?? e), ...(Array.isArray(logs) ? logs : [])].join("\n");
  if (!/InstructionError|Error processing Instruction|Program \w+ failed: /.test(text)) return null;
  const [, program, why] = /Program (\w+) failed: ([^\n"]+)/.exec(text) ?? [];
  if (program === SystemProgram.programId.toBase58()) return null;
  if (program === ASSOCIATED_TOKEN_PROGRAM_ID.toBase58() && /: 0x0$/.test(why)) return ACCOUNT_GIVEN_AWAY;
  return programErrorName(e) ?? (program ? `${program}: ${why}` : firstLine(e));
}

const usdoText = (base: bigint) => (Number(base) / 1e6).toString();
/** "3 small prizes of 25 USDO (75 USDO; numbers 0, 4, 9)"; the first 20 numbers. */
const prizesText = (numbers: number[], each: bigint) =>
  `${numbers.length} small prize(s) of ${usdoText(each)} USDO (${usdoText(each * BigInt(numbers.length))} USDO; numbers ${numbers.slice(0, 20).join(", ")}${numbers.length > 20 ? ", ..." : ""})`;
