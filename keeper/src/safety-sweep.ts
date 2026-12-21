import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { log } from "./act.ts";
import { matchPda, matchPdaFromHead } from "../../app/src/lib/chain/core/pdas.ts";
import { carFieldAt, carLen } from "../../app/src/lib/chain/many-seat.ts";
import { discriminatorOf } from "./lists.ts";

/**
 * The safety sweep: finishes what a Player who left would have finished. One run reads the Matches, sends the steps that
 * are due and exits; a timer starts it every 5 minutes. A Match is Open, Active or Closed (a settle or a refund closes it
 * in one instruction; only `close_match` is left). Four cases:
 *  - `finalize`: an Active Match whose result base's committed table already holds, 10 minutes after the sweep first saw it
 *    committed: the Game's `finalize` (core's `settle_match`), then `close_match`;
 *  - `finish`: a Closed Match, 10 minutes after the sweep first saw it: `close_match`;
 *  - `refund`: an Open Match nobody joined, or an Active one with no result, once its deadline has passed: `refund_match`;
 *  - `untabled`: a joined Match that got no table in its Game's table wait (5 minutes): the Game's `refund_untabled`, then
 *    `close_match` (ticket 58). No grace: the Players' pages had the same five minutes.
 * A many-seat Match (a Railcar car) is a fifth case and a second way into `finish`:
 *  - `ride`: a car that left (or is due to leave) and whose ride nobody finished, `RIDE_TIMEOUT_SECS` after it left, or a
 *    car still Boarding (once core's boarding has ended it is refunded): the one step a Player's page would have sent (the
 *    Game's adapter picks it: start the ride, the signal that applies its Impact, the Table's commit, `finalize`, or core's
 *    refund once 24 h have passed), one per sweep;
 *  - `finish`: a car core is refunding or has closed: each page's refund, then the closes of its marks, pages and itself.
 * Every send is idempotent, so a page that did the step first costs nothing. A Match the sweep tried once and finds in the
 * same state on the next sweep is stuck: it raises an alert and is not retried.
 */

/** A Match must have been waiting this long (seconds) before the sweep steps in for the Players. */
/** Sends that left a Match at the same place before it is called stuck. */
export const TRIES_BEFORE_ALERT = 2;
/** Sweeps in a row whose send threw before the Match is called stuck (30 minutes at one sweep per 5). */
export const ERRORS_BEFORE_ALERT = 6;
/** An alerted Match is retried this often. */
export const RETRY_ALERTED_SECS = 3600;
/** A full chain scan runs at least this often (seconds); the runs between take their candidates from the database. */
export const FULL_SCAN_SECS = Number(process.env.KEEPER_SWEEP_FULL_SCAN_SECS ?? 60 * 60);
export const GRACE_SECS = Number(process.env.KEEPER_SWEEP_GRACE_SECS ?? 10 * 60);
/**
 * A car's ride is left to its Players' pages this long after it left: Railcar's 90 s draw window plus its 10-minute ride cap
 * and a margin. A car that held its minimum this long ago and never left is late by as much.
 */
export const RIDE_TIMEOUT_SECS = Number(process.env.KEEPER_SWEEP_RIDE_TIMEOUT_SECS ?? 15 * 60);
export type Stage = "open" | "active" | "closed";
const STAGES: Stage[] = ["open", "active", "closed"];

/** The few facts of a Match the sweep picks candidates from. */
export interface Head {
  address: PublicKey;
  game: PublicKey;
  stage: Stage;
  /** A second side joined. */
  joined: boolean;
  openedAt: number;
  deadline: number;
  /** Set for a many-seat Match (a car); its stage is mapped onto the Match stages (Boarding open, Departed active, Refunding and Closed closed). */
  car?: CarFacts;
}

/** What the sweep reads of a car to tell whether its ride was left unfinished. */
export interface CarFacts {
  seated: number;
  minSeats: number;
  /** When the car first held its minimum (0 never). */
  firstMinAt: number;
  departedAt: number;
  /** From this time anyone may refund the car through core. */
  refundAfter: number;
}

/** Core's stage byte of a car (`ledger::many_seat`), mapped onto the Match stages. */
const CAR_STAGES: Record<number, Stage> = { 0: "open", 1: "active", 2: "closed", 3: "closed" };
let carDiscriminator: Buffer | null = null;

/** A car's head from a sliced scan row (its first `SLICE_LEN` bytes hold every field read here); null when the row is not a car. */
export function carHeadAt(address: PublicKey, data: Buffer): Head | null {
  carDiscriminator ??= discriminatorOf("ManySeatMatch");
  if (data.length < carLen() || !data.subarray(0, 8).equals(carDiscriminator)) return null;
  const opener = carFieldAt("opener");
  if (!matchPda(new PublicKey(data.subarray(opener, opener + KEY_LEN)), data.readBigUInt64LE(carFieldAt("n"))).equals(address)) return null;
  const stage = CAR_STAGES[data[carFieldAt("stage")]];
  if (!stage) return null;
  const at = (field: string) => Number(data.readBigInt64LE(carFieldAt(field)));
  const game = carFieldAt("game");
  return {
    address,
    game: new PublicKey(data.subarray(game, game + KEY_LEN)),
    stage,
    joined: true,
    openedAt: at("opened_at"),
    deadline: at("deadline_abs"),
    car: { seated: data[carFieldAt("seated")], minSeats: data[carFieldAt("min_seats")], firstMinAt: at("first_min_at"), departedAt: at("departed_at"), refundAfter: at("refund_after") },
  };
}

/** A Match's or a car's head. */
export const anyHeadOf = (address: PublicKey, data: Buffer): Head | null => headOf(address, data) ?? carHeadAt(address, data);

/**
 * Bytes of a Match account the sweep reads: through the `stage` byte of the longest layout. The byte's offset moves with the
 * second side (an `Option<Party>`), so it cannot be a `memcmp`; the slice keeps each row small.
 */
export const SLICE_LEN = 320;

const KEY_LEN = 32;
/** A side: Player, seat key and Entry Limit start (i64). */
const PARTY_LEN = 2 * KEY_LEN + 8;
/** `MatchState`: discriminator, bump, rules version (u16), then the record: id (opener, n), meta (private, asset), game, settle authority, deploy slot, entry, opened_at, deadline, deadline_abs, then side A. */
const GAME_AT = 8 + 1 + 2 + KEY_LEN + 8 + 2;
const OPENED_AT = GAME_AT + 2 * KEY_LEN + 8 + 8;
const DEADLINE_AT = OPENED_AT + 8;
/** Side B's `Option` tag; side A ends here. */
const B_AT = DEADLINE_AT + 8 + 8 + PARTY_LEN;

let discriminator: Buffer | null = null;

/** Reads a Match's head from the first `SLICE_LEN` bytes of its account; null when the row is not a Match. */
export function headOf(address: PublicKey, data: Buffer): Head | null {
  discriminator ??= discriminatorOf("MatchState");
  if (data.length <= B_AT || !data.subarray(0, 8).equals(discriminator)) return null;
  if (!matchPdaFromHead(data)?.equals(address)) return null;
  const game = new PublicKey(data.subarray(GAME_AT, GAME_AT + KEY_LEN));
  const openedAt = Number(data.readBigInt64LE(OPENED_AT));
  const deadline = Number(data.readBigInt64LE(DEADLINE_AT));
  const joined = data[B_AT] === 1;
  // paired_at (i64) and the Tournament (u64) sit between side B and the stage.
  const stageAt = B_AT + 1 + (joined ? PARTY_LEN : 0) + 16;
  const stage = stageAt < data.length ? STAGES[data[stageAt]] : undefined;
  return stage ? { address, game, stage, joined, openedAt, deadline } : null;
}

// ---- state kept between runs -------------------------------------------------------------------------------------

/** What the sweep remembers about a Match it has met. */
export interface Seen {
  /** When the sweep first found it waiting. */
  since: number;
  /** The Match's progress that `tries` and `errors` count at; they restart when the Match moves. Absent before the first attempt. */
  triedAt?: string;
  /** Sends that went out and left the Match at `triedAt`. */
  tries?: number;
  /** Sweeps in a row at `triedAt` whose send threw (a 429, a failed simulation): not tries, the send may not have gone out. */
  errors?: number;
  /** When the sweep last sent or attempted a step. */
  lastTryAt?: number;
  /** An alert was raised for it; it is retried once an hour so it can recover, and the alert clears when it moves. */
  alerted?: boolean;
  /** The case it was found in when that is not the stage's own (an Active Match refunded untabled). */
  case?: Case;
}

export interface SweepState {
  seen: Record<string, Seen>;
  /** When the last full chain scan finished (unix seconds). */
  fullScanAt?: number;
  /** Active Matches asked about and found with no committed result: when to ask again. */
  quiet?: Record<string, Quiet>;
}

/** Back-off for an Active Match whose Table holds no result. `key` is what the check looked at; a change of it asks again at once. */
export interface Quiet {
  key: string;
  asked: number;
  next: number;
}

/** Seconds to wait after the 1st, 2nd, 3rd... check that found no result; the last repeats. The hourly scan asks regardless. */
export const QUIET_BACKOFF_SECS = [5 * 60, 15 * 60, 30 * 60, 60 * 60];

export interface SweepStore {
  load(): SweepState;
  save(state: SweepState): void;
}

export const memorySweepStore = (initial: SweepState = { seen: {} }): SweepStore => {
  let state = structuredClone(initial);
  return { load: () => structuredClone(state), save: (s) => void (state = structuredClone(s)) };
};

/** A SweepState kept in a JSON file; a missing or unreadable file is no state. */
export function fileSweepStore(path: string): SweepStore {
  return {
    load() {
      try {
        return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as SweepState) : { seen: {} };
      } catch {
        return { seen: {} };
      }
    },
    save(state) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(state));
    },
  };
}

// ---- the sweep ----------------------------------------------------------------------------------------------------

export interface ListingFinding {
  level: "WARN" | "ERROR";
  message: string;
}

/** What the sweep reaches the chain through: tests replace it. */
export interface SweepDeps {
  listings?(now: number): Promise<ListingFinding[]>;
  /** Every Match, read as heads (a sliced, paged scan). */
  scan(): Promise<Head[]>;
  /**
   * The Matches the database (fed by the Helius webhook) says still have an account. With `readHeads` this lets a run skip the
   * scan; without them every run scans. Throws when the database cannot be read.
   */
  dbMatches?(): Promise<PublicKey[]>;
  /**
   * The cars a Game is boarding now (Railcar's Config names one): read every run, so a car opened since the last hourly scan
   * is still looked at (a car whose boarding ended is refunded).
   */
  boardingCars?(): Promise<PublicKey[]>;
  /** Reads these Match accounts by address; `gone` lists the ones that no longer exist. */
  readHeads?(addresses: PublicKey[]): Promise<{ heads: Head[]; gone: PublicKey[] }>;
  /** Tells the database these Match accounts no longer exist. */
  markGone?(addresses: PublicKey[]): Promise<void>;
  /** Base's committed copy of the Match's Table holds its result (so `finalize` would settle it). */
  committed(head: Head): Promise<boolean>;
  /** Where the Match is now: a key that changes when a step lands; null once it is closed away. */
  progress(address: PublicKey): Promise<string | null>;
  finalize(head: Head): Promise<void>;
  /** `close_match` of a Closed Match; for a car, its refund pages and closes. Throws when a step fails with the Match unmoved. */
  finish(address: PublicKey): Promise<void>;
  refund(head: Head): Promise<void>;
  /**
   * The one step a car's unfinished ride needs now, through its Game's adapter. Throws `Deferred` when nothing is due yet (the
   * ride is still inside its time), which is not a try.
   */
  ride?(head: Head): Promise<void>;
  /**
   * Why an Active Match with no committed result is waiting, read after `committed` said no: `untabled` (no Assignment, and
   * its Game's table wait is over: `refundUntabled` refunds it, ticket 58), `unbegun` (its Assignment's start window closed
   * before it began: the refund comes once the table moves past its epoch, so it is asked about every 5 minutes instead of
   * backed off, ticket 59), or null.
   */
  waiting?(head: Head): Promise<"untabled" | "unbegun" | null>;
  /** The Game's `refund_untabled`. */
  refundUntabled?(head: Head): Promise<void>;
  /**
   * Railcar's Tables, judged on their own after the Matches: a Table waiting for a car core refunded or closed before it rode
   * (a page's refund never sends `skip_car`) passes it over and its Car closes. Not run on a dry run.
   */
  tables?(): Promise<void>;
}

export type Case = "finalize" | "finish" | "refund" | "untabled" | "ride";

export interface Candidate {
  address: PublicKey;
  case: Case;
  /** Seconds the sweep has known it waiting. */
  ageSecs: number;
  /** `send`: steps due now; `wait`: inside the grace; `stuck`: already tried at this place, alerted. */
  action: "send" | "wait" | "stuck";
}

/** Stuck Matches have their own mail alert. A listing error needs the sweep heartbeat to alert too. */
export function sweepOutcome(report: Pick<SweepReport, "alerts" | "listings">) {
  const failed = report.listings.some(f => f.level === "ERROR");
  return { heartbeat: failed ? "fail" : "ok", exitCode: failed || report.alerts.length ? 1 : 0 } as const;
}

export interface SweepReport {
  listings: ListingFinding[];
  /** Matches the scan returned, by stage. */
  scanned: Partial<Record<Stage, number>>;
  candidates: Candidate[];
  /** Every Match currently stuck (the unit fails while there are any). */
  alerts: string[];
  /** Alerts raised by this run. */
  newAlerts: string[];
  /** `db`: candidates came from the database; `full`: the hourly chain scan; `fallback`: the database failed, so the chain was scanned. */
  mode: "db" | "full" | "fallback";
  /** Found by a full scan with something to do, but unknown to the database (the webhook missed them). */
  dbMisses: string[];
}

/** Thrown by a send that did not go out for a reason that is no fault of the Match (the hourly spend cap): not counted as a try. */
export class Deferred extends Error {}

const label = (a: PublicKey) => a.toBase58();

/** Picks the case a head falls in; `finalize` also needs the committed check, made by the caller. */
function caseOf(h: Head, now: number): Case | null {
  if (h.car) {
    const c = h.car;
    // A Boarding car is looked at every run (the ride step waits, not a try, when nothing is due): past core's boarding end it
    // is refunded, and a car that held its minimum and never left is sent on its way.
    if (h.stage === "open") return "ride";
    if (h.stage === "active") return now - c.departedAt >= RIDE_TIMEOUT_SECS ? "ride" : null;
    return "finish";
  }
  if (h.stage === "open") return !h.joined && now > h.deadline ? "refund" : null;
  if (h.stage === "active") return now - h.openedAt >= GRACE_SECS ? "finalize" : null;
  return "finish";
}

/**
 * Where this run's Matches come from. Between hourly scans: the database's Matches plus any Match the sweep already tracks,
 * read by address. Hourly (or when the database is unavailable): the full chain scan, as before.
 */
async function findHeads(deps: SweepDeps, state: SweepState, now: number, dryRun: boolean, forceFull: boolean, report: SweepReport, next: SweepState) {
  const hasDb = !!(deps.dbMatches && deps.readHeads);
  const full = !hasDb || forceFull || now - (state.fullScanAt ?? 0) >= FULL_SCAN_SECS;
  let dbAddresses: PublicKey[] | null = null;
  if (hasDb) {
    try {
      dbAddresses = await deps.dbMatches!();
    } catch (e) {
      log("sweep", "-", `database unreadable (${String((e as Error).message ?? e).split("\n")[0].slice(0, 160)}): scanning the chain`);
      report.mode = "fallback";
    }
  }
  const tellGone = async (gone: PublicKey[]) => {
    if (!gone.length || dryRun) return;
    await deps.markGone!(gone).catch((e) => log("sweep", "-", `could not tell the database ${gone.length} Match(es) are gone: ${String((e as Error).message ?? e).slice(0, 160)}`));
  };
  if (hasDb && dbAddresses && !full) {
    const tracked = Object.keys(state.seen).map((k) => new PublicKey(k));
    const boarding = deps.boardingCars
      ? await deps.boardingCars().catch((e) => (log("sweep", "-", `boarding car unreadable (${String((e as Error).message ?? e).slice(0, 160)})`), [] as PublicKey[]))
      : [];
    const byId = new Map([...dbAddresses, ...tracked, ...boarding].map((a) => [label(a), a]));
    const { heads, gone } = await deps.readHeads!([...byId.values()]);
    await tellGone(gone);
    report.mode = "db";
    return { heads, dbIds: null as Set<string> | null };
  }
  const heads = await deps.scan();
  if (report.mode !== "fallback") report.mode = "full";
  if (!dryRun) next.fullScanAt = now;
  if (!dbAddresses) return { heads, dbIds: null };
  const live = new Set(heads.map((h) => label(h.address)));
  // The full scan returns only eligible v2 Matches. Confirm absence before retiring a database candidate.
  const unlisted = dbAddresses.filter((a) => !live.has(label(a)));
  if (!dryRun && unlisted.length) {
    const confirmed = await deps.readHeads!(unlisted).catch((e) => {
      log("sweep", "-", `could not confirm missing Match accounts: ${String(e.message ?? e).slice(0, 160)}`);
      return null;
    });
    if (confirmed) await tellGone(confirmed.gone);
  }
  return { heads, dbIds: new Set(dbAddresses.map(label)) };
}

export async function safetySweep(deps: SweepDeps, store: SweepStore, opts: { now: number; dryRun?: boolean; full?: boolean }): Promise<SweepReport> {
  const { now, dryRun = false, full = false } = opts;
  const state = store.load();
  const next: SweepState = { seen: {}, fullScanAt: state.fullScanAt, quiet: {} };
  const report: SweepReport = { listings: [], scanned: {}, candidates: [], alerts: [], newAlerts: [], mode: "full", dbMisses: [] };

  const { heads, dbIds } = await findHeads(deps, state, now, dryRun, full, report, next);

  for (const head of heads) {
    report.scanned[head.stage] = (report.scanned[head.stage] ?? 0) + 1;
    let kind = caseOf(head, now);
    if (!kind) {
      // A departed car is not looked at for its first minutes, but it stays tracked: the next run between hourly scans reads it
      // by address, and the hourly scan is no longer the only way to find it.
      if (head.car && head.stage === "active") next.seen[label(head.address)] = state.seen[label(head.address)] ?? { since: now };
      continue;
    }
    const id = label(head.address);
    // The webhook's open_match table lists head-to-head Matches only: a car the full scan finds is no miss.
    if (dbIds && !head.car && !dbIds.has(id)) report.dbMisses.push(id);
    let seen = state.seen[id] && { ...state.seen[id] };
    // An untabled refund that did not land yet is looked at afresh: a table may have come since.
    if (kind === "finalize" && (!seen || seen.case === "untabled")) {
      const quietKey = `${head.stage}:${head.deadline}`;
      const q = state.quiet?.[id]?.key === quietKey ? state.quiet[id] : undefined;
      // Past the Match deadline there is no waiting: no result on the Table means a refund, which anyone may send.
      const pastDeadline = now >= head.deadline;
      if (!pastDeadline && q && report.mode === "db" && now < q.next) {
        next.quiet![id] = q;
        continue;
      }
      let committed: boolean;
      try {
        committed = await deps.committed(head);
      } catch (e) {
        log("sweep", id, `ERROR reading the Table: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
        continue;
      }
      if (!committed) {
        if (!pastDeadline) {
          let why: "untabled" | "unbegun" | null = null;
          try {
            why = deps.waiting ? await deps.waiting(head) : null;
          } catch (e) {
            log("sweep", id, `ERROR reading why it waits: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
          }
          if (why !== "untabled") {
            const asked = (q?.asked ?? 0) + 1;
            const wait = why === "unbegun" ? QUIET_BACKOFF_SECS[0] : QUIET_BACKOFF_SECS[Math.min(asked, QUIET_BACKOFF_SECS.length) - 1];
            next.quiet![id] = { key: quietKey, asked, next: now + wait };
            delete next.seen[id];
            continue;
          }
          kind = "untabled";
        } else kind = "refund";
      }
    }
    seen ??= { since: now };
    if (kind === "untabled") seen.case = "untabled";
    else delete seen.case;
    next.seen[id] = seen;

    const ageSecs = now - seen.since;
    // A ride case is already past its own timeout.
    const ready = kind === "refund" || kind === "untabled" || kind === "ride" || ageSecs >= GRACE_SECS;
    const candidate: Candidate = { address: head.address, case: kind, ageSecs, action: ready ? "send" : "wait" };
    report.candidates.push(candidate);
    if (!ready) continue;

    const here = await deps.progress(head.address);
    if (here === null) {
      delete next.seen[id];
      report.candidates.pop();
      continue;
    }
    if (seen.triedAt !== here) {
      // It moved (or this is the first attempt): earlier tries and errors belong to another place.
      seen.triedAt = here;
      seen.tries = 0;
      seen.errors = 0;
      seen.alerted = false;
    }
    if ((seen.tries ?? 0) >= TRIES_BEFORE_ALERT || (seen.errors ?? 0) >= ERRORS_BEFORE_ALERT) {
      candidate.action = "stuck";
      const why = (seen.tries ?? 0) >= TRIES_BEFORE_ALERT ? `${kind} was sent ${seen.tries} times and the Match is still at ${here}` : `${kind} failed ${seen.errors} sweeps in a row at ${here}`;
      report.alerts.push(seen.alerted ? `${id} is stuck` : `${id} is stuck: ${why}`);
      if (!seen.alerted) {
        if (!dryRun) seen.alerted = true;
        report.newAlerts.push(`${id} is stuck: ${why}`);
      }
      if (now - (seen.lastTryAt ?? 0) < RETRY_ALERTED_SECS) continue;
    }
    if (kind === "refund" && head.stage === "active") {
      // A result may have been committed since the first look: read once more just before sending, and finish it instead.
      let committed: boolean;
      try {
        committed = await deps.committed(head);
      } catch (e) {
        log("sweep", id, `ERROR reading the Table before the refund: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
        continue;
      }
      if (committed) {
        kind = candidate.case = "finalize";
        candidate.action = "wait";
        seen.since = now;
        continue;
      }
    }
    if (dryRun) continue;
    seen.lastTryAt = now;
    try {
      if (kind === "ride") {
        if (!deps.ride) continue;
        await deps.ride(head);
      } else if (kind === "refund") {
        await deps.refund(head);
        await deps.finish(head.address);
      } else if (kind === "untabled") {
        if (!deps.refundUntabled) throw new Error("no refund_untabled sender");
        await deps.refundUntabled(head);
        await deps.finish(head.address);
      } else {
        if (kind === "finalize") await deps.finalize(head);
        await deps.finish(head.address);
      }
      seen.tries = (seen.tries ?? 0) + 1;
      seen.errors = 0;
    } catch (e) {
      if (e instanceof Deferred) {
        log("sweep", id, `wait: ${kind} deferred, ${e.message}`);
        continue;
      }
      seen.errors = (seen.errors ?? 0) + 1;
      log("sweep", id, `ERROR ${kind}: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
    }
    if ((await deps.progress(head.address)) === null) delete next.seen[id];
  }

  if (!dryRun && deps.tables) {
    try {
      await deps.tables();
    } catch (e) {
      log("sweep", "-", `ERROR Railcar Tables: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
    }
  }
  if (!dryRun) store.save(next);
  if (deps.listings) report.listings = await deps.listings(now);
  return report;
}
