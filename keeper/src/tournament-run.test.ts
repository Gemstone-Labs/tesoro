import anchor from "@coral-xyz/anchor";
import { tournamentPda, txpRecordPda } from "../../app/src/lib/chain/core/pdas.ts";
import { loadIdl } from "./runtime.ts";
import { readFileSync } from "node:fs";
import { MAGICBLOCK_WINDOW_SECS } from "../../app/src/lib/tournament/rules.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey, SendTransactionError, SystemProgram } from "@solana/web3.js";
import { CORE_ID } from "../../app/src/lib/chain/core/pdas.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "../../app/src/lib/chain/core/token.ts";
import { ORAO_PROGRAM_ID, oraoFulfilledData } from "../../app/src/lib/chain/core/orao.ts";
import { recordFilters, type TournamentState, type TxpRecordState } from "../../app/src/lib/chain/core/tournament-state.ts";
import { Budget } from "./act.ts";
import { PAYOUT_SHARE, PRIZE_LAMPORTS, drawStep, memoryAskMemo, missedTournaments, mayWaitForCap, planTournament, refusalOf, scanRecords, sealBatches, tournamentRun, type DrawInputs, type TournamentDeps, type TournamentHistory, type TournamentView } from "./tournament-run.ts";

const NOW = 1_800_000_000;
const DAY = 86_400;
const config = { tournamentSecs: 7 * DAY, sealGraceSecs: DAY, usdoMint: Keypair.generate().publicKey } as never;
const window = (n: bigint, end: number) => ({ n, end, sealGraceSecs: DAY }) as never;
const read = (core: { config: unknown; tournament: unknown }) => ({ ...core }) as Parameters<typeof missedTournaments>[0];

describe("which Tournaments are missed", () => {
  it("none when tesoro_core has no Config", () => assert.deepEqual(missedTournaments(read({ config: null, tournament: null }), NOW), []));
  it("Tournament 1 when none was ever opened", () => assert.deepEqual(missedTournaments(read({ config, tournament: null }), NOW), [1n]));
  it("nothing while the latest still sells", () => assert.deepEqual(missedTournaments(read({ config, tournament: window(4n, NOW + 1) }), NOW), []));
  it("the next one once the latest has ended", () => assert.deepEqual(missedTournaments(read({ config, tournament: window(4n, NOW) }), NOW), [5n]));
  it("every one that was missed, oldest first", () => assert.deepEqual(missedTournaments(read({ config, tournament: window(4n, NOW - 15 * DAY) }), NOW), [5n, 6n, 7n]));
});

// ---- The draw step (backup-vrf-design.md, "Keeper") ----------------------------------------------------------------

const FROM = 1_000_000;
const SEED = new Uint8Array(32).fill(5);
const CANDIDATE = Keypair.generate().publicKey;
type Req = DrawInputs["t"]["req"];
const req = (o: Partial<Req> = {}): Req => ({ asked: "nobody", window: 0n, end: 0, pending: false, oraoSeed: SEED, oraoRequest: CANDIDATE, ...o });
const t = (r: Partial<Req> = {}, backup = true): DrawInputs["t"] => ({ n: 5n, stage: "drawing", backup, drawFrom: FROM, req: req(r) });
const at = (secs: number) => FROM + secs;
const step = (x: Partial<DrawInputs> & Pick<DrawInputs, "t" | "now">) => drawStep({ oraoRequest: null, triedAsk: () => false, ...x });
const answered = { owner: ORAO_PROGRAM_ID, data: oraoFulfilledData(SEED, new Uint8Array(64).fill(1)) };

describe("the draw step", () => {
  it("asks MagicBlock within two windows for every timer phase", () => {
    const timer = readFileSync(new URL("../deploy/tesoro-tournament-run.timer", import.meta.url), "utf8");
    assert.match(timer, /^Unit=tesoro-tournament-run\.service$/m);
    const minutes = Number(/^OnCalendar=\*:0\/(\d+)$/m.exec(timer)?.[1]);
    assert.ok(minutes > 0 && 60 % minutes === 0, "expected a uniform minute schedule");
    const period = minutes * 60;
    const missed: number[] = [];
    for (let phase = 0; phase < period; phase++) {
      let elapsed = phase;
      while (elapsed < 2 * Number(MAGICBLOCK_WINDOW_SECS) && step({ t: t(), now: at(elapsed) }).do !== "ask_magicblock") {
        elapsed += period;
      }
      if (elapsed >= 2 * Number(MAGICBLOCK_WINDOW_SECS)) missed.push(phase);
    }
    assert.deepEqual(missed, [], "seconds from draw start to first tick that miss both windows");
    assert.match(timer, /^AccuracySec=1s$/m);
  });

  it("asks MagicBlock in window 0 and then waits for it", () => {
    assert.deepEqual(step({ t: t(), now: at(5) }), { do: "ask_magicblock", window: 0n, latestOrao: null });
    const waits = step({ t: t({ asked: "magicblock", window: 0n, pending: true }), now: at(60) });
    assert.deepEqual([waits.do, "failing" in waits], ["wait", false]);
  });

  it("asks again in the next MagicBlock window, but never with under 30 s left in it", () => {
    const asked0 = t({ asked: "magicblock", window: 0n, pending: true });
    assert.deepEqual(step({ t: asked0, now: at(150) }), { do: "ask_magicblock", window: 1n, latestOrao: null });
    assert.deepEqual(step({ t: asked0, now: at(270) }), { do: "ask_magicblock", window: 1n, latestOrao: null });
    const late = step({ t: asked0, now: at(271) });
    assert.deepEqual([late.do, "failing" in late], ["wait", true], "nobody asked in this window");
    assert.deepEqual(step({ t: t({ asked: "magicblock", window: 22n, pending: true }), now: at(3_570) }), { do: "ask_magicblock", window: 23n, latestOrao: null });
    assert.equal(step({ t: t({ asked: "magicblock", window: 22n, pending: true }), now: at(3_571) }).do, "wait");
  });

  it("commits ORAO's seed in window 24, then creates ORAO's request once", () => {
    const mb23 = t({ asked: "magicblock", window: 23n, pending: true });
    assert.deepEqual(step({ t: mb23, now: at(3_600) }), { do: "commit_orao", window: 24n, latestOrao: null });
    const committed = t({ asked: "orao", window: 24n, pending: true });
    assert.deepEqual(step({ t: committed, now: at(3_610) }), { do: "ask_orao", window: 24n, request: CANDIDATE });
    const tried = step({ t: committed, now: at(3_610), triedAsk: () => true });
    assert.deepEqual([tried.do, "failing" in tried], ["wait", true], "already tried in this window, and the ask failed");
    const asked = step({ t: committed, now: at(3_610), oraoRequest: { owner: ORAO_PROGRAM_ID, data: new Uint8Array(749) } });
    assert.deepEqual([asked.do, "failing" in asked], ["wait", false], "ORAO's request exists: wait for its answer");
  });

  it("without the backup, MagicBlock keeps its 150 s windows after the hour", () => {
    assert.deepEqual(step({ t: t({ asked: "magicblock", window: 23n, pending: true }, false), now: at(3_600) }), { do: "ask_magicblock", window: 24n, latestOrao: null });
  });

  it("consumes a valid ORAO answer first, in any window", () => {
    const committed = t({ asked: "orao", window: 24n, pending: true });
    assert.deepEqual(step({ t: committed, now: at(3_610), oraoRequest: answered }), { do: "draw_from_orao", request: CANDIDATE });
    assert.deepEqual(step({ t: committed, now: at(4_300), oraoRequest: answered }), { do: "draw_from_orao", request: CANDIDATE });
    assert.equal(step({ t: committed, now: at(4_300), oraoRequest: { owner: Keypair.generate().publicKey, data: answered.data } }).do, "ask_magicblock", "an answer not owned by ORAO is no answer");
  });

  it("restart case: empty window-24 request, the fee cap fails it again and again, window 25 asks MagicBlock", () => {
    const memo = memoryAskMemo();
    const committed = t({ asked: "orao", window: 24n, pending: true });
    const tried = (w: bigint) => memo.tried(5n, w);
    // First run in window 24: ask_orao (it fails on the chain: FeeTooHigh), and the keeper marks the window.
    assert.equal(step({ t: committed, now: at(3_610), triedAsk: tried }).do, "ask_orao");
    memo.mark(5n, 24n);
    // A restart in window 24 with the memo: nothing.
    assert.equal(step({ t: committed, now: at(3_900), triedAsk: tried }).do, "wait");
    // A restart that lost the memo repeats the ask, never more than once per window it runs in.
    assert.equal(step({ t: committed, now: at(3_900), triedAsk: () => false }).do, "ask_orao");
    // Window 25 (MagicBlock): never a late ask_orao; the MagicBlock ask names the still-empty candidate.
    assert.deepEqual(step({ t: committed, now: at(4_205), triedAsk: () => false }), { do: "ask_magicblock", window: 25n, latestOrao: CANDIDATE });
  });

  it("in window 26 a fresh ORAO commit names the previous candidate", () => {
    assert.deepEqual(step({ t: t({ asked: "orao", window: 24n, pending: true }), now: at(4_350) }), { do: "commit_orao", window: 26n, latestOrao: CANDIDATE });
    assert.deepEqual(step({ t: t({ asked: "magicblock", window: 25n, pending: true }), now: at(4_350) }), { do: "commit_orao", window: 26n, latestOrao: null });
  });
});

// ---- Planning by stage --------------------------------------------------------------------------------------------

const k = () => Keypair.generate().publicKey;
const plan = { grand: 50n, bigEach: 10n, bigCount: 2, smallPrize: 5n, smallCount: 3, remainder: 0n };
const rules = { prize: { grandBps: 2_500, bigCount: 2, bigBps: 250, smallBps: 7_000, smallPrize: 5n, maxSmall: 4_096 }, maxPayoutPerTxp: 19_000n, sealGraceSecs: 60, reviewSecs: 600, claimSecs: 3_600 };
const tState = (o: Partial<TournamentState>): TournamentState =>
  ({
    address: k(), n: 3n, start: 0, end: 1_000, rules, stage: "running", totalTxp: 0n, payer: k(), sealCursor: 0n, recordsDigest: new Uint8Array(32), sealedAt: 0, frozen: 0n, plan, backup: false, drawFrom: 0,
    req: req(), randomness: new Uint8Array(32).fill(2), drawnAt: 0, bigResolved: 0, bigWinners: Array(11).fill(null), bigToRollover: 0, bigPaid: 0, smallDone: new Uint8Array(512), ...o,
  }) as TournamentState;
const record = (o: Partial<TxpRecordState>): TxpRecordState => ({ address: k(), n: 3n, account: k(), txp: 100n, sealedStart: 0n, sealed: false, excluded: false, payer: k(), ...o });
const view = (t: TournamentState, o: Partial<TournamentView> = {}): TournamentView => ({ t, previous: "drawing", now: 0, records: async () => [], shards: async () => [], oraoRequest: async () => null, triedAsk: () => false, recordsKept: async () => true, ...o });

describe("planning a Tournament", () => {
  it("seals unsealed records from the end of the seal grace, then finishes sealing", async () => {
    const rs = [record({}), record({ sealed: true })];
    assert.equal((await planTournament(view(tState({}), { now: 1_059, records: async () => rs }))).do, "wait");
    const s = await planTournament(view(tState({}), { now: 1_060, records: async () => rs }));
    assert.equal(s.do, "seal");
    assert.deepEqual(s.do === "seal" && s.records, [rs[0]]);
    assert.equal((await planTournament(view(tState({}), { now: 1_060, records: async () => [record({ sealed: true })] }))).do, "finish_seal");
  });

  it("requests the draw after review, and only once the previous Tournament has requested its own", async () => {
    const sealed = tState({ stage: "sealed", sealedAt: 2_000 });
    assert.equal((await planTournament(view(sealed, { now: 2_599 }))).do, "wait");
    assert.equal((await planTournament(view(sealed, { now: 2_600, previous: "sealed" }))).do, "wait");
    assert.equal((await planTournament(view(sealed, { now: 2_600, previous: "rolledOver" }))).do, "request_draw");
    assert.equal((await planTournament(view(tState({ n: 1n, stage: "sealed", sealedAt: 2_000 }), { now: 2_600, previous: null }))).do, "request_draw");
  });

  it("resolves the big prizes in order from the next unresolved one, then pays the small ones, then rolls over", async () => {
    const ana = record({ txp: 1_000n, sealed: true });
    const drawn = tState({ stage: "drawn", totalTxp: 1_000n, drawnAt: 5_000 });
    const s = await planTournament(view(drawn, { now: 5_000, records: async () => [ana] }));
    assert.equal(s.do, "resolve_big");
    assert.deepEqual(s.do === "resolve_big" && s.prizes.map((p) => [p.prize, p.record?.toBase58()]), [0, 1, 2].map((i) => [i, ana.address.toBase58()]));
    const resolved = tState({ ...drawn, bigResolved: 3 });
    const pay = await planTournament(view(resolved, { now: 5_000, records: async () => [ana] }));
    assert.deepEqual(pay.do === "pay_small" && pay.prizes.map((p) => p.prize), [0, 1, 2]);
    const smallDone = new Uint8Array(512);
    smallDone[0] = 0b101;
    const some = await planTournament(view(tState({ ...resolved, smallDone }), { now: 5_000, records: async () => [ana] }));
    assert.deepEqual(some.do === "pay_small" && some.prizes.map((p) => p.prize), [1]);
    smallDone[0] = 0b111;
    assert.equal((await planTournament(view(tState({ ...resolved, smallDone }), { now: 5_000, records: async () => [ana] }))).do, "wait", "big prizes wait for their claims");
    assert.equal((await planTournament(view(resolved, { now: 8_600, records: async () => [ana] }))).do, "roll_over", "after the claim window, unpaid prizes roll over");
  });

  it("fails while a small prize has no record in the list, and not once every small prize is paid", async () => {
    const [ana, ben] = [record({ txp: 1n, sealed: true }), record({ txp: 999n, sealed: true, sealedStart: 1n })];
    const resolved = tState({ stage: "drawn", totalTxp: 1_000n, drawnAt: 5_000, bigResolved: 3 });
    const plan = (t: TournamentState, records: TxpRecordState[]) => planTournament(view(t, { now: 5_000, records: async () => records }));
    const whole = await plan(resolved, [ana, ben]);
    assert.deepEqual(whole.do === "pay_small" && [whole.prizes.length, whole.uncovered], [3, 0]);
    const short = await plan(resolved, [ana]);
    assert.deepEqual([short.do, "failing" in short], ["wait", true]);
    const done = await plan(tState({ ...resolved, smallDone: new Uint8Array(512).fill(0b111, 0, 1) }), [ana]);
    assert.deepEqual([done.do, "failing" in done], ["wait", false]);
  });

  it("closes the Tournament, then its records, then its shards", async () => {
    assert.equal((await planTournament(view(tState({ stage: "rolledOver" })))).do, "close_tournament");
    const shard = { address: k(), n: 3n, index: 0, records: 1n, totalTxp: 1n, sealed: 1n, payer: k() };
    const closed = tState({ stage: "closed" });
    assert.equal((await planTournament(view(closed, { shards: async () => [shard], records: async () => [record({})] }))).do, "close_records");
    const notKept = await planTournament(view(closed, { shards: async () => [shard], records: async () => [record({})], recordsKept: async () => false }));
    assert.equal(notKept.do, "wait", "no record closes before the history keeps a copy");
    assert.equal((await planTournament(view(closed, { shards: async () => [shard] }))).do, "close_shards");
    assert.equal((await planTournament(view(closed, { shards: async () => Array(16).fill(null) }))).do, "done");
  });
});

describe("a run over several Tournaments", () => {
  /** Runs once over `states` (Tournaments 1, 2, ...); returns the Tournaments something was sent for and how the run ended. */
  async function run(states: TournamentState[], o: Partial<TournamentDeps> = {}) {
    const latest = { ...states.at(-1)!, end: NOW + DAY };
    const landed: bigint[] = [];
    const deps: TournamentDeps = {
      read: async () => ({ config: { tournamentSecs: 7 * DAY, sealGraceSecs: DAY, usdoMint: k(), latestTournament: BigInt(states.length) }, tournament: latest }) as never,
      // One step each is enough here: a Tournament that moved reads as gone.
      tournaments: async (ns) => ns.map((n) => (landed.includes(n) ? null : (states[Number(n) - 1] ?? null))),
      records: async (n) => [record({ n, address: txpRecordPda(n, k()) })],
      shards: async () => [{ address: k(), n: 1n, index: 0, records: 1n, totalTxp: 1n, sealed: 1n, payer: k() }],
      infos: async (keys) => keys.map(() => null),
      send: async (ixs) => {
        landed.push(states.find((t) => ixs[0].keys.some((m) => m.pubkey.equals(t.address)))!.n);
        return "sig";
      },
      memo: memoryAskMemo(),
      limits: { magicblockMaxLamports: 1n, oraoMaxLamports: 1n },
      alert: async () => true,
      ...o,
    };
    const ctx = { settings: { dryRun: false, hourlyCapLamports: 1e15 }, budget: new Budget(1e15), payer: Keypair.generate(), now: NOW } as never;
    const error = await tournamentRun(ctx, deps).then(() => null, (e: Error) => e.message);
    return { landed, error };
  }
  /** A Tournament whose records are due for sealing. */
  const sealing = (n: bigint) => tState({ n, address: tournamentPda(n), end: NOW - 2 * DAY });

  it("takes the others on when one Tournament's records cannot be read, and fails at the end", async () => {
    const records = async (n: bigint) => {
      if (n === 1n) throw new Error("the records did not come back");
      return [record({ n, address: txpRecordPda(n, k()) })];
    };
    const r = await run([sealing(1n), sealing(2n), sealing(3n)], { records });
    assert.deepEqual(r.landed, [2n, 3n]);
    assert.match(r.error ?? "", /Tournament\(s\) 1 failed/);
  });

  it("takes every Tournament on while the history does not answer, and fails at the end", async () => {
    const down = async () => {
      throw new Error("the database is unreachable");
    };
    const history: TournamentHistory = { kept: down, keep: down, index: down, done: down };
    const r = await run([tState({ n: 1n, address: tournamentPda(1n), stage: "closed" }), sealing(2n)], { history });
    assert.deepEqual(r.landed, [2n], "no record closes without its copy, and Tournament 2 is sealed");
    assert.match(r.error ?? "", /Tournament\(s\) 1, 2 failed/);
  });

  it("takes the others on when one Tournament's step is not sent, and fails at the end", async () => {
    let first = true;
    const send = async () => {
      if (first) return ((first = false), Promise.reject(new Error("fetch failed")));
      return "sig";
    };
    const r = await run([sealing(1n), sealing(2n)], { send, tournaments: async (ns) => ns.map((n) => (first ? sealing(n) : null)) });
    assert.match(r.error ?? "", /Tournament\(s\) 1 failed/);
  });

  it("ends well when every Tournament went as far as it could", async () => {
    const r = await run([sealing(1n), sealing(2n)]);
    assert.deepEqual(r, { landed: [1n, 2n], error: null });
  });
});

describe("how long small prizes may wait for the hourly cap", () => {
  const H = 3_600;
  it("until the hours the cap needs for them, plus three, are all that is left", () => {
    // 0.5 SOL an hour, 80% of it for prizes: 195 new winners an hour, so 850 take 5 hours.
    const cap = 500_000_000;
    assert.equal(Math.ceil(850 / Math.floor((cap * PAYOUT_SHARE) / PRIZE_LAMPORTS)), 5);
    assert.deepEqual([mayWaitForCap(850, 8 * H + 1, cap), mayWaitForCap(850, 8 * H, cap)], [true, false]);
    assert.deepEqual([mayWaitForCap(1, 4 * H + 1, cap), mayWaitForCap(1, 4 * H, cap)], [true, false]);
  });
  it("with a cap under one prize, one prize an hour", () => {
    assert.deepEqual([mayWaitForCap(10, 13 * H + 1, 0), mayWaitForCap(10, 13 * H, 0)], [true, false]);
  });
});

describe("why a small prize was not paid", () => {
  const preflight = (program: PublicKey, code: number, extra: string[] = []) =>
    new SendTransactionError({
      action: "simulate",
      signature: "",
      transactionMessage: `Transaction simulation failed: Error processing Instruction 1: custom program error: 0x${code.toString(16)}`,
      logs: [`Program ${program.toBase58()} invoke [1]`, ...extra, `Program ${program.toBase58()} failed: custom program error: 0x${code.toString(16)}`],
    });

  it("names what a program refused", () => {
    assert.equal(refusalOf(preflight(ASSOCIATED_TOKEN_PROGRAM_ID, 0)), "the winner's USDO account belongs to another wallet");
    assert.equal(refusalOf(preflight(CORE_ID, 2015, ["Program log: AnchorError caused by account: recipient. Error Code: ConstraintTokenOwner. Error Number: 2015."])), "ConstraintTokenOwner");
    assert.equal(refusalOf(new Error('transaction abc failed: {"InstructionError":[1,{"Custom":0}]}')), 'transaction abc failed: {"InstructionError":[1,{"Custom":0}]}');
  });

  it("blames no prize for the network, the blockhash or a keeper wallet short of SOL", () => {
    for (const e of [
      new Error("fetch failed"),
      new Error("429 Too Many Requests"),
      new SendTransactionError({ action: "simulate", signature: "", transactionMessage: "Transaction simulation failed: Blockhash not found" }),
      preflight(SystemProgram.programId, 1),
    ])
      assert.equal(refusalOf(e), null, String(e));
  });
});

describe("transactions", () => {
  it("seal batches fit a transaction and hold at most 18 records", () => {
    const records = Array.from({ length: 40 }, () => record({}));
    const payer = k();
    const batches = sealBatches(payer, 3n, records);
    assert.deepEqual(batches.flat(), records);
    for (const b of batches) assert.ok(b.length <= 18);
    assert.ok(batches.length >= 3);
  });

  it("lists a Tournament's records by discriminator and number", async () => {
    let asked: unknown;
    const conn = { getProgramAccounts: async (_p: PublicKey, c: unknown) => ((asked = c), []) } as never;
    assert.deepEqual(await scanRecords(conn, 3n), []);
    assert.deepEqual((asked as { filters: unknown }).filters, recordFilters(3n));
  });
});

it("scans only v2 TXP records", async () => {
  const account = k();
  const current = txpRecordPda(3n, account);
  const coder = new anchor.BorshAccountsCoder(loadIdl("tesoro_core"));
  const data = await coder.encode("TxpRecord", { bump: 1, n: new anchor.BN(3), account, txp: new anchor.BN(5), sealed_start: new anchor.BN(0), sealed: true, excluded: false, payer: account });
  const conn = { getProgramAccounts: async () => [k(), current].map(pubkey => ({ pubkey, account: { data } })) } as never;
  assert.deepEqual((await scanRecords(conn, 3n)).map(r => r.address), [current]);
});
