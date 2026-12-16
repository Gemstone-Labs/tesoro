import { Connection } from "@solana/web3.js";
import { readCore } from "@/lib/chain/core/state";
import { CORE_ID } from "@/lib/chain/core/pdas";
import { decodeTxpRecord, readPrizeMoney, readTournaments, recordFilters, stageAtLeast, type TournamentState } from "@/lib/chain/core/tournament-state";
import { baseRpc, gpaRpc } from "@/lib/chain/rpc-config";
import { recomputeDraw, type SealedRecord } from "@/lib/tournament/draw-check";
import { livePrizes } from "@/lib/tournament/odds";
import { pastTournament, planJson, stageTimes, type CurrentTournament, type PastTournament, type PayoutTxs, type TournamentView } from "@/lib/tournament/view";
import { configuredRpc } from "../history/configured-rpc";
import type { Rpc } from "../history/rpc";
import { keptRecords, prizesOf, tournamentEvents, type AccountPrize } from "./history";

/** How many drawn Tournaments the page lists. */
const PAST = 3;
const FRESH_MS = 30_000;

let conns: { base: Connection; gpa: Connection } | null = null;
const connections = () => (conns ??= { base: new Connection(baseRpc(process.env.TESORO_BASE_RPC), { commitment: "confirmed" }), gpa: new Connection(gpaRpc(process.env.TESORO_GPA_RPC), { commitment: "confirmed" }) });

/** The sealed records of Tournament `n`: the history's copy once the keeper made it, else the chain's records. */
export async function sealedRecords(n: bigint, rpc: Rpc | null = null, gpa: Pick<Connection, "getProgramAccounts"> = connections().gpa): Promise<{ records: SealedRecord[]; from: "copy" | "chain" }> {
  if (rpc) {
    const kept = await keptRecords(rpc, n);
    if (kept.length) return { from: "copy", records: kept.map((r) => ({ address: r.record, account: r.account, txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded })) };
  }
  const rows = await gpa.getProgramAccounts(CORE_ID, { commitment: "confirmed", filters: recordFilters(n) });
  return {
    from: "chain",
    records: rows.map((r) => {
      const d = decodeTxpRecord(r.pubkey, r.account.data);
      return { address: d.address.toBase58(), account: d.account.toBase58(), txp: d.txp, sealedStart: d.sealedStart, excluded: d.excluded };
    }),
  };
}

async function payoutsOf(rpc: Rpc | null, n: bigint): Promise<PayoutTxs> {
  const out: PayoutTxs = { small: new Map(), big: new Map() };
  if (!rpc) return out;
  for (const e of await tournamentEvents(rpc, n)) {
    if (e.name === "SmallPrizePaid") out.small.set(Number(e.payload.prize), e.signature);
    if (e.name === "BigPrizeClaimed") out.big.set(Number(e.payload.prize), e.signature);
  }
  return out;
}

function current(t: TournamentState, money: { pool: bigint; rollover: bigint }): CurrentTournament {
  // Before the draw: the plan at the live TXP total. From the draw on: what the draw froze.
  const live = stageAtLeast(t.stage, "drawing") ? { frozen: t.frozen, plan: t.plan, promised: t.frozen - t.plan.remainder } : livePrizes({ ...money, totalTxp: t.totalTxp, rules: t.rules.prize, maxPayoutPerTxp: t.rules.maxPayoutPerTxp });
  const whole = money.pool + money.rollover;
  return {
    n: Number(t.n),
    stage: t.stage,
    start: t.start,
    end: t.end,
    ...stageTimes(t),
    totalTxp: t.totalTxp.toString(),
    pool: money.pool.toString(),
    rollover: money.rollover.toString(),
    promised: live.promised.toString(),
    carried: (whole > live.frozen ? whole - live.frozen : 0n).toString(),
    plan: planJson(live.plan),
    maxPayoutPerTxp: t.rules.maxPayoutPerTxp.toString(),
  };
}

async function build(now: number): Promise<TournamentView> {
  const { base } = connections();
  const core = await readCore(base);
  const latest = core.config?.latestTournament ?? 0n;
  const setUp = core.config !== null;
  if (!latest) return { now, setUp, current: null, past: [] };
  const rpc = await configuredRpc();
  const recent = Array.from({ length: Number(latest < 8n ? latest : 8n) }, (_, i) => latest - BigInt(i));
  const states = (await readTournaments(base, recent)).filter((t): t is TournamentState => t !== null);
  const live = states.find((t) => t.n === latest);
  // A lagging RPC can miss the Tournament Config names: fail the read (the page offers Try again), never "no Tournament yet".
  if (!live) throw new Error(`Tournament ${latest} is missing from the read.`);
  const drawn = states.filter((t) => stageAtLeast(t.stage, "drawn") && t.totalTxp > 0n && t.drawnAt > 0).slice(0, PAST);
  const programId = CORE_ID.toBytes();
  const past: PastTournament[] = [];
  for (const t of drawn) {
    const [{ records }, payouts] = await Promise.all([sealedRecords(t.n, rpc), payoutsOf(rpc, t.n)]);
    past.push(pastTournament(t, await recomputeDraw({ programId, n: t.n, randomness: t.randomness, totalTxp: t.totalTxp, plan: t.plan }, records), payouts, now));
  }
  return { now, setUp, current: current(live, await readPrizeMoney(base, live.n)), past };
}

let cache: { at: number; view: TournamentView } | null = null;
let inflight: Promise<TournamentView> | null = null;

/** The Tournament page's data, cached 30 s; one build at a time. */
export async function getTournamentView(): Promise<TournamentView> {
  if (cache && Date.now() - cache.at < FRESH_MS) return { ...cache.view, now: Math.floor(Date.now() / 1000) };
  inflight ??= build(Math.floor(Date.now() / 1000))
    .then((view) => {
      cache = { at: Date.now(), view };
      return view;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** The prizes an Account won (the prize notifications); empty without the history database. */
export async function accountPrizes(account: string): Promise<AccountPrize[]> {
  const rpc = await configuredRpc();
  return rpc ? prizesOf(rpc, account) : [];
}
