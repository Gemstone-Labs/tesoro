import anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { TABLE_PHASE as BURST_PHASE, canFinalizeTable as burstCanFinalize } from "../../app/src/games/block-puzzle/live-chain.ts";
import { BLOCK_PUZZLE_PROGRAM_ID } from "../../app/src/games/block-puzzle/chain.ts";
import { HOLDEM_PROGRAM_ID, canFinalizeTable as holdemCanFinalize } from "../../app/src/games/holdem/chain.ts";
import { TRADING_DUEL_PROGRAM_ID, canFinalizeTable as duelCanFinalize } from "../../app/src/games/trading-duel/chain.ts";
import { VANGUARD_PROGRAM_ID } from "../../app/src/games/vanguard/chain.ts";
import { canFinalizeTable as vanguardCanFinalize } from "../../app/src/games/vanguard/chain.ts";
import { decodeMatch, type CoreMatch } from "../../app/src/lib/chain/core/state.ts";
import { GAME_LISTING_SLICE, PROGRAM_DATA_SLICE, listingFrom } from "../../app/src/lib/chain/game-listing.ts";
import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import { untabledRefundDue } from "../../app/src/lib/chain/match-status.ts";
import { Raced, act, finalizeOrRaced, log, type Ctx } from "./act.ts";
import { makeScanRpc, scanProgramAccounts, type ScanRpc } from "./credits.ts";
import { CORE_ID, gameRecordOf, programDataOf } from "./kit.ts";
import { discriminatorOf } from "./lists.ts";
import { closeMatchIx, refundMatchIx } from "./core-ix.ts";
import { solanaFetch } from "./runtime.ts";
import type { Rpc } from "../../app/src/server/history/rpc.ts";
import { historyRpc } from "./history.ts";
import { Deferred, SLICE_LEN, anyHeadOf, carHeadAt, headOf, type Head, type ListingFinding, type SweepDeps } from "./safety-sweep.ts";
import { RAILCAR_PROGRAM_ID, configPda as railcarConfigPda, decodeConfig as decodeRailcarConfig } from "../../app/src/games/railcar/chain.ts";
import { decodeCar, refundCarIx } from "../../app/src/lib/chain/many-seat.ts";
import { awayOpeners, stepOffAway } from "./away.ts";
import { buildAlert, recordBuilds, type BuildDeps } from "./build.ts";
import { connReader } from "./reader.ts";
import { lostCommit } from "./recommit.ts";
import { finishCarOf, railcarRideStep, reconcileRailcarTables, rideProgress } from "./railcar-sweep.ts";
import { sendIxs } from "./send.ts";

type GameChain = Ctx["burst" | "holdem" | "duel" | "vanguard"];
type Assignment = NonNullable<Awaited<ReturnType<GameChain["readAssignment"]>>>;
type Table = NonNullable<Awaited<ReturnType<GameChain["readTableOnBase"]>>>;

/** The chain of each Game the sweep can finalize: its Assignment, base's committed copy of the Table, and `finalize`. */
function gameOf(ctx: Ctx, game: PublicKey) {
  const adapters: {
    id: PublicKey;
    chain: Pick<GameChain, "readAssignment" | "readTableOnBase" | "refundUntabled"> & {
      readTable(viewer: Ctx["hsigner"], a: Assignment): Promise<Table | null>;
      commitTable(payer: Ctx["hsigner"], a: Assignment): Promise<string>;
      finalize(payer: Ctx["hsigner"], a: Assignment): Promise<string>;
      finalizeIx(caller: PublicKey, a: Assignment): Promise<unknown>;
    };
    canFinalize(base: Table, a: Assignment, now: number): boolean;
  }[] = [
    { id: BLOCK_PUZZLE_PROGRAM_ID, chain: ctx.burst, canFinalize: burstCanFinalize },
    { id: HOLDEM_PROGRAM_ID, chain: ctx.holdem, canFinalize: holdemCanFinalize },
    { id: TRADING_DUEL_PROGRAM_ID, chain: ctx.duel, canFinalize: duelCanFinalize },
    { id: VANGUARD_PROGRAM_ID, chain: ctx.vanguard, canFinalize: vanguardCanFinalize },
  ];
  return adapters.find((g) => g.id.equals(game)) ?? null;
}

/** The Match as it is now; null once its account is closed away. */
const fetchMatch = async (ctx: Ctx, address: PublicKey): Promise<CoreMatch | null> => {
  const info = await ctx.conn.getAccountInfo(address, "confirmed");
  return info ? decodeMatch(info.data) : null;
};

/** `close_match` of a Closed Match, sent with the keeper's key. A Match that is not Closed is no step for the sweep to take. */
async function closeFinished(ctx: Ctx, address: PublicKey, subject: (address: PublicKey) => string): Promise<void> {
  const m = await fetchMatch(ctx, address);
  if (!m) return;
  if (m.stage !== "closed") throw new Error(`stalled: the Match is still ${m.stage}`);
  const r = await act(ctx, "sweep", subject(address), "close_match (the Match is settled or refunded)", () =>
    sendIxs(ctx.conn, ctx.payer, [closeMatchIx({ caller: ctx.payer.publicKey, matchState: address, matchPayer: m.payer })], { units: 100_000 }),
  );
  if (r.detail === "budget") throw new Deferred("hourly spend cap reached");
  if (!r.ok && r.detail !== "raced") throw new Error(r.detail);
}

/**
 * Why an Active Match with no committed result waits (`SweepDeps.waiting`): `untabled` with no Assignment once the Game's
 * table wait after the join is over (the same rule as the Players' pages), `unbegun` once its Assignment's start window closed.
 * Base cannot tell a Match that never began from one still playing on a delegated table, so a long Match past its start
 * window is also asked about every 5 minutes: two reads each time.
 */
export function waitingOf(a: { startDeadline: number } | null, deadline: number, nowS: number): "untabled" | "unbegun" | null {
  if (!a) return untabledRefundDue(deadline, nowS) ? "untabled" : null;
  return nowS > a.startDeadline ? "unbegun" : null;
}

/** Sends the Game's `refund_untabled`; a refusal for a Match that is no longer Active (a page or another run did it) is a lost race. */
export async function untabledOrRaced<S>(chain: { refundUntabled(payer: S, match: PublicKey): Promise<string> }, signer: S, match: PublicKey, stillActive: () => Promise<boolean>): Promise<string> {
  try {
    return await chain.refundUntabled(signer, match);
  } catch (e) {
    if (!(await stillActive().catch(() => true))) throw new Raced("the Match was already refunded by another caller");
    throw e;
  }
}

/** Addresses per getMultipleAccounts call (the RPC limit is 100). */
const READ_BATCH = 100;

const games = Object.entries({ ...GAME_IDS, railcar: RAILCAR_PROGRAM_ID });

type ListingRows = ({ data: Buffer } | null)[];
type SliceConfig = { commitment: "confirmed"; dataSlice: { offset: number; length: number }; minContextSlot?: number };
type ListingReader = {
  getMultipleAccountsInfoAndContext(keys: PublicKey[], config: SliceConfig): Promise<{ context: { slot: number }; value: ListingRows }>;
  getMultipleAccountsInfo(keys: PublicKey[], config: SliceConfig): Promise<ListingRows>;
};

function listingWarning(error: unknown): ListingFinding {
  const message = error instanceof Error ? error.message : String(error);
  return { level: "WARN", message: `listing check failed: ${message.split(/\r?\n/)[0]}` };
}

export async function checkListings(conn: ListingReader, now: number, allowed = ""): Promise<ListingFinding[]> {
  const unlisted = new Set(allowed.split(",").map(id => id.trim()));
  const findings: ListingFinding[] = [];
  let slots: ListingRows | undefined;
  let minContextSlot: number | undefined;
  try {
    const { context, value } = await conn.getMultipleAccountsInfoAndContext(games.map(([, game]) => programDataOf(game)), {
      commitment: "confirmed", dataSlice: PROGRAM_DATA_SLICE,
    });
    if (value.length !== games.length) throw new Error("incomplete ProgramData response");
    minContextSlot = context.slot;
    slots = value;
  } catch (error) {
    findings.push(listingWarning(error));
  }

  let records: ListingRows;
  try {
    // A Game may have been re-listed since deployment. Never compare against an older bank.
    records = await conn.getMultipleAccountsInfo(games.map(([, game]) => gameRecordOf(game)), {
      commitment: "confirmed", dataSlice: GAME_LISTING_SLICE, minContextSlot,
    });
    if (records.length !== games.length) throw new Error("incomplete GameRecord response");
  } catch (error) {
    return [listingWarning(error)];
  }

  games.forEach(([name, game], i) => {
    const id = game.toBase58();
    const record = records[i];
    const program = slots?.[i];
    let until: bigint;
    let state: ReturnType<typeof listingFrom> | "not registered";
    try {
      if (record !== null && record.data.length !== GAME_LISTING_SLICE.length) {
        findings.push({ level: "ERROR", message: `GameRecord for ${name} is malformed` });
        return;
      }
      until = record?.data.readBigInt64LE() ?? 0n;
      if (until <= BigInt(now) && unlisted.has(id)) return;
      if (until > BigInt(now) && !slots) return;
      if (program && program.data.length !== PROGRAM_DATA_SLICE.length) {
        findings.push({ level: "ERROR", message: `ProgramData for ${name} is malformed` });
        return;
      }
      state = record ? listingFrom(record.data, program?.data ?? null, now) : "not registered";
    } catch {
      findings.push({ level: "ERROR", message: `GameRecord for ${name} is malformed` });
      return;
    }
    if (state === "listed") {
      if (until <= BigInt(now + 14 * 86400)) {
        const expiry = new Date(Number(until) * 1000).toISOString();
        findings.push({ level: "WARN", message: `Game ${name} listing expires on ${expiry}` });
      }
      return;
    }
    const command = `pnpm --filter @tesoro/keeper exec tsx scripts/register-game.ts ${id}`;
    const register = record ? "" : `${command} --keypair <upgrade authority file> then `;
    findings.push({ level: "ERROR", message: `Game ${name} is ${state}. Run ${register}${command} --list --keypair <admin file> --listed-days 365` });
  });
  return findings;
}

/** The Match accounts the webhook-fed `open_match` table says are not closed yet (migration 0024). */
export async function dbMatches(db: Rpc): Promise<PublicKey[]> {
  const rows = (await db("open_match_sweep_candidates", {})) as string[] | null;
  if (!Array.isArray(rows)) throw new Error("open_match_sweep_candidates returned no list");
  return rows.map((r) => new PublicKey(r));
}

/** Tells `open_match` these accounts are closed on chain, so later runs stop reading them. */
export async function markGone(db: Rpc, addresses: PublicKey[]): Promise<void> {
  if (addresses.length) await db("open_match_account_gone", { p_match_states: addresses.map((a) => a.toBase58()) });
}

/** Reads Match heads by address (a sliced `getMultipleAccounts`, 1 credit per 100); only an explicit null proves an account is gone. */
export async function readHeadsByAddress(rpc: Pick<ScanRpc, "call">, addresses: PublicKey[]): Promise<{ heads: Head[]; gone: PublicKey[] }> {
  const heads: Head[] = [];
  const gone: PublicKey[] = [];
  for (let i = 0; i < addresses.length; i += READ_BATCH) {
    const batch = addresses.slice(i, i + READ_BATCH);
    const res = await rpc.call("getMultipleAccounts", [batch.map((a) => a.toBase58()), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: SLICE_LEN } }]);
    const value = res.value as ({ data: [string, string] } | null)[];
    if (value.length !== batch.length) throw new Error("incomplete getMultipleAccounts response");
    batch.forEach((address, j) => {
      const row = value[j];
      if (row === null) {
        gone.push(address);
        return;
      }
      // An allocated legacy Match is ineligible for this sweep but still exists for rollback.
      const head = anyHeadOf(address, Buffer.from(row.data[0], "base64"));
      if (head) heads.push(head);
    });
  }
  return { heads, gone };
}

/** The sweep over the real chain. Matches are found with a sliced, paged scan on the base layer. */
export function realSweepDeps(ctx: Ctx, env: NodeJS.ProcessEnv = process.env): SweepDeps {
  const gpa = new Connection(ctx.settings.gpaRpc, { commitment: "confirmed", fetch: solanaFetch, disableRetryOnRateLimit: true });
  const rpc = makeScanRpc(ctx.settings.gpaRpc, solanaFetch, (p, c) => gpa.getProgramAccounts(p, c).then(rows => [...rows]));
  const subject = (address: PublicKey) => `match=${address.toBase58().slice(0, 8)}`;
  const db = historyRpc(env);
  if (!db) log("sweep", "-", "no SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY: every run scans the chain");

  // Assignments read by `committed` this run, so `waiting` does not read them again.
  const assignments = new Map<string, Assignment | null>();

  // The spend cap needs the balance before the first send, not on a run that sends nothing.
  let observed = false;
  const observeBalance = async () => {
    if (observed) return;
    observed = true;
    ctx.budget.observe(await ctx.conn.getBalance(ctx.payer.publicKey));
  };

  // The Games' records and deploy slots, read by address: two calls a run, no program scan.
  const buildDeps: BuildDeps = {
    list: async () => {
      const keys = games.map(([, game]) => gameRecordOf(game));
      return (await ctx.conn.getMultipleAccountsInfo(keys, "confirmed")).flatMap((info, i) => (info ? [{ pubkey: keys[i], data: info.data }] : []));
    },
    read: connReader(ctx.conn),
    send: (ixs, opts) => sendIxs(ctx.conn, ctx.payer, ixs, opts),
    deploySlots: async (programs) =>
      (await ctx.conn.getMultipleAccountsInfo(programs.map(programDataOf), { commitment: "confirmed", dataSlice: PROGRAM_DATA_SLICE })).map((info) => (info && info.data.length === PROGRAM_DATA_SLICE.length ? info.data.readBigUInt64LE(0) : null)),
  };

  return {
    listings: now => checkListings(ctx.conn, now, env.SWEEP_UNLISTED_GAMES),
    builds: async () => {
      await observeBalance();
      const reports = await recordBuilds(ctx, buildDeps, "sweep");
      return { builds: new Map(reports.map((r) => [r.build.game.toBase58(), r.build])), alerts: reports.map(buildAlert).filter((a) => a !== null) };
    },
    openedNumber: async (head) => (await fetchMatch(ctx, head.address))?.opened.number ?? null,
    away: (open) => awayOpeners(buildDeps.read, open, ctx.now),
    ...(db && {
      dbMatches: () => dbMatches(db),
      readHeads: (addresses: PublicKey[]) => readHeadsByAddress(rpc, addresses),
      markGone: (addresses: PublicKey[]) => markGone(db, addresses),
    }),
    stepOffAway: async (car) => {
      await stepOffAway(buildDeps.read, ctx.payer.publicKey, car, ctx.now, async (seat, ix) => {
        const r = await act(ctx, "sweep", subject(car), `step_off_many_seat_match (seat ${seat.index}: the rider is on a Break)`, () => sendIxs(ctx.conn, ctx.payer, [ix], { units: 300_000 }));
        if (!r.ok) throw new Error(r.detail);
      });
    },
    boardingCars: async () => {
      const info = await ctx.conn.getAccountInfo(railcarConfigPda());
      if (!info) return [];
      const car = decodeRailcarConfig(info.data).boardingMatch;
      return car.equals(PublicKey.default) ? [] : [car];
    },
    scan: async () => {
      const rowsOf = (name: string) => scanProgramAccounts(rpc, CORE_ID, { filters: [{ memcmp: { offset: 0, bytes: anchor.utils.bytes.bs58.encode(discriminatorOf(name)) } }], dataSlice: { offset: 0, length: SLICE_LEN } });
      const matches = (await rowsOf("MatchState")).map((r) => headOf(r.pubkey, r.account.data));
      const cars = (await rowsOf("ManySeatMatch")).map((r) => carHeadAt(r.pubkey, r.account.data));
      return [...matches, ...cars].filter((h): h is Head => !!h);
    },
    committed: async (head) => {
      const game = gameOf(ctx, head.game);
      if (!game) return false;
      const a = await game.chain.readAssignment(head.address);
      assignments.set(head.address.toBase58(), a ?? null);
      // A failed read throws: the sweep must not read it as "no result" and refund a Match whose result is committed.
      const base = a ? await game.chain.readTableOnBase(a) : null;
      return !!a && !!base && game.canFinalize(base, a, ctx.now);
    },
    progress: async (address, step) => {
      const info = await ctx.conn.getAccountInfo(address);
      if (info && carHeadAt(address, info.data)) return carProgressKey(address, info.data, step === "refund" ? null : (match) => rideProgress(ctx, match, rpc));
      const m = await fetchMatch(ctx, address);
      return m ? m.stage : null;
    },
    finalize: async (head) => {
      await observeBalance();
      const game = gameOf(ctx, head.game);
      if (!game) throw new Error(`unknown game ${head.game.toBase58()}`);
      const a = await game.chain.readAssignment(head.address);
      if (!a) throw new Error("no Assignment");
      const r = await act(ctx, "sweep", subject(head.address), "finalize (the committed table holds the result)", () => finalizeOrRaced(game.chain, ctx.hsigner, a));
      if (r.detail === "budget") throw new Deferred("hourly spend cap reached");
      if (!r.ok && r.detail !== "raced") throw new Error(r.detail);
    },
    finish: async (address) => {
      await observeBalance();
      const info = await ctx.conn.getAccountInfo(address);
      if (info && carHeadAt(address, info.data)) return finishCarOf(ctx, address, rpc);
      await closeFinished(ctx, address, subject);
    },
    ride: async (head) => {
      await observeBalance();
      if (!head.game.equals(RAILCAR_PROGRAM_ID)) throw new Error(`no ride adapter for game ${head.game.toBase58()}`);
      await railcarRideStep(ctx, head.address, rpc);
    },
    tables: async () => {
      await observeBalance();
      await reconcileRailcarTables(ctx, rpc);
    },
    waiting: async (head) => {
      const game = gameOf(ctx, head.game);
      if (!game || !head.joined) return null;
      const id = head.address.toBase58();
      const a = assignments.has(id) ? assignments.get(id)! : await game.chain.readAssignment(head.address);
      return waitingOf(a ?? null, head.deadline, ctx.now);
    },
    resend: async (head) => {
      const game = gameOf(ctx, head.game);
      // Hold'em's own timer repeats its commits every minute (holdem-reveal.ts).
      if (!game || !head.joined || head.game.equals(HOLDEM_PROGRAM_ID)) return false;
      const id = head.address.toBase58();
      const a = assignments.has(id) ? assignments.get(id)! : await game.chain.readAssignment(head.address);
      const live = a && (await game.chain.readTable(ctx.hsigner, a));
      if (!live) return false;
      const lost = lostCommit(live, await game.chain.readTableOnBase(a), head.address, ctx.now);
      if (lost !== "unsent") return lost === "sent";
      // The table already plays its next Match: in Block Burst's hidden seconds nothing of ours may touch it.
      if (head.game.equals(BLOCK_PUZZLE_PROGRAM_ID) && live.phase === BURST_PHASE.getReady) return true;
      await observeBalance();
      const r = await act(ctx, "sweep", subject(head.address), "commit_table (the result is on the rollup and not on base)", () => game.chain.commitTable(ctx.hsigner, a));
      if (!r.ok) throw new Error(r.detail);
      return true;
    },
    refundUntabled: async (head) => {
      await observeBalance();
      const game = gameOf(ctx, head.game);
      if (!game) throw new Error(`unknown game ${head.game.toBase58()}`);
      const stillActive = async () => (await fetchMatch(ctx, head.address))?.stage === "active";
      const r = await act(ctx, "sweep", subject(head.address), "refund_untabled (joined, no table within the Game's table wait)", () => untabledOrRaced(game.chain, ctx.hsigner, head.address, stillActive));
      if (r.detail === "budget") throw new Deferred("hourly spend cap reached");
      if (!r.ok && r.detail !== "raced") throw new Error(r.detail);
    },
    refund: async (head) => {
      await observeBalance();
      const r = await act(ctx, "sweep", subject(head.address), head.car ? "refund_many_seat_match (past its refund time, or its Game was upgraded)" : "refund_match (past its deadline, its Game upgraded, or its opener away)", async () => {
        if (head.car) return sendIxs(ctx.conn, ctx.payer, [refundCarIx(ctx.payer.publicKey, { address: head.address, game: head.game })], { units: 300_000 });
        const ix = await refundMatchIx(ctx.conn, { caller: ctx.payer.publicKey, payer: ctx.payer.publicKey, matchState: head.address });
        if (!ix) throw new Raced("the Match was already closed by another caller");
        return sendIxs(ctx.conn, ctx.payer, [ix], { units: 300_000 });
      });
      if (r.detail === "budget") throw new Deferred("hourly spend cap reached");
      if (!r.ok && r.detail !== "raced") throw new Error(r.detail);
    },
  };
}

// ---- many-seat cars (Railcar) -------------------------------------------------------------------------------------

/** Where a car is: core's stage, seats and refunds owed, and while it rides its Table on both layers (a ride step moves one). */
export async function carProgressKey(address: PublicKey, data: Buffer, ride: ((match: PublicKey) => Promise<string>) | null): Promise<string> {
  const car = decodeCar(address, data);
  const key = `car:${car.stage}:${car.owed}:${car.seated}:${car.pages}`;
  // A refund is core's own decision: its key is read from core alone (`ride` null), so a rollup that is down cannot hold it.
  if (!ride || car.stage !== "departed" || !car.game.equals(RAILCAR_PROGRAM_ID)) return key;
  return `${key}:${await ride(address)}`;
}
