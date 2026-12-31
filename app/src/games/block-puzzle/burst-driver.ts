import type { PublicKey } from "@solana/web3.js";
import { ChainClock, deviceNow, readClockAccount, wakeOnReturn } from "@/lib/chain/chain-clock";
import { atNextEpoch, startNote } from "../../lib/chain/table-clean";
import { accountOfSigner, BlockPuzzleChain, type ChainSigner } from "./chain";
import { atAssignedEpoch } from "../../lib/chain/table-epoch";
import { sessionFromTable, type BurstSession } from "@/lib/chain/burst-read";
import { matchAddressOf } from "@/lib/chain/match-id";
import { matchProgress } from "@/lib/chain/match-progress";
import { UNBEGUN_NOTE, isCancelling } from "@/lib/chain/match-status";
import { resultOf, type ChainMatch } from "@/lib/chain/read";
import { receiptPda as settledPda } from "@/lib/chain/core/pdas";
import { commitPhase, setCommitPending, type CommitState } from "@/lib/chain/commit-pending";
import type { GetToken } from "@/lib/chain/demo-client";
import { createFinisher } from "@/lib/chain/finish-match";
import { finalizeAndFinishFree, finishMatchFree } from "@/lib/chain/finish-match-client";
import { finalizeFree, refundUntabledFree } from "@/lib/chain/game-finalize";
import { plainError } from "@/lib/errors";
import {
  BLOCK_BURST_PROGRAM_ID,
  TABLE_PHASE,
  FREEZE_OFFSET_SLOTS,
  paceLimit,
  phaseAt,
  runLogOf,
  tableOf,
  type Assignment,
  type BlockBurstChain,
  type OwnBoard,
  type PlayerSigner,
  type Table,
} from "./live-chain";
import { mergeClock, runRemainingMs, sampleClock, slotNow, type SlotClock } from "./live-clock";
import { MIN_GAP_MS, OPENER_EXTRA_MS, STEP_IN_MS, nextStep, type Step } from "./live-driver";
import { resumeState } from "./resume";
import { BurstSubmitter } from "./burst-submitter";
import { acquireSubmitterLock, type SubmitterLock } from "./submitter-lock";
import type { MatchRun } from "./BlockPuzzleGame";
import { winOf } from "@/lib/tournament/win";

/** Where a Block Burst Match is in its life, read from the chain and the rollup's clock. */
export type Stage =
  | "loading"
  | "notfound"
  | "spectator"
  /** You fund a Player's side and do not play it. */
  /** Open: nobody has joined. */
  | "waiting"
  /** Joined: no table has been chosen yet. */
  | "table"
  | "cancelling"
  /** At the table: seating, check-in, the Seed. */
  | "setup"
  /** The Seed is in; the run starts on the clock. */
  | "getReady"
  | "playing"
  /** The window is over; the result is being written, committed and paid. */
  | "closing"
  | "settled";

export interface BurstView {
  stage: Stage;
  match: ChainMatch | null;
  seat: 0 | 1 | null;
  assignment: Assignment | null;
  /** The public table from the rollup (the committed one once the Match is settled). */
  table: Table | null;
  /** The rollup's slot clock; the screen's timers are the table's `start_slot` measured against it. */
  clock: SlotClock | null;
  /** The live run, once it has begun and this tab is the one that sends the moves. */
  run: MatchRun | null;
  /** Another tab of this browser is playing this Match for you. */
  elsewhere: boolean;
  /** Your run ended before the clock did. */
  ownOver: boolean;
  /** Why the Match ended (`REASON`), once known. */
  reason: number | null;
  /** The scores and Seed of the finished Match, while the table still holds them. */
  result: BurstSession | null;
  note: string;
  error: string | null;
  sigs: { label: string; sig: string; layer: "base" | "tee" }[];
  /** The tesoro_core refund deadline passed on an unfinished Match. */
  refundable: boolean;
  commit: CommitState | null;
  /** Reads of the table keep failing: what is shown may be behind. */
  reconnecting: boolean;
}

export const initialBurstView = (): BurstView => ({
  stage: "loading",
  match: null,
  seat: null,
  assignment: null,
  table: null,
  clock: null,
  run: null,
  elsewhere: false,
  ownOver: false,
  reason: null,
  result: null,
  note: "",
  error: null,
  sigs: [],
  refundable: false,
  commit: null,
  reconnecting: false,
});

/** The stage a Player sees for an assigned Match, from the table the rollup holds. */
/** `behind`: the table still holds the previous Match, so begin_match is clearing it for this one. */
export function tableStage(i: { hasTable: boolean; running: boolean; phase: string | null; closed: boolean; began: boolean; behind?: boolean }): Stage {
  if (!i.hasTable) return "table";
  if (i.behind) return "setup";
  const live = i.phase === "running" || i.phase === "frozen" || i.phase === "grace";
  if (i.running || (live && i.began)) return "playing";
  if (i.phase === "getReady" || live) return "getReady";
  return i.phase === "ended" || i.closed ? "closing" : "setup";
}

const errText = plainError;
const now = deviceNow;

/** The facts about a table that decide the driver's next step; unchanged for a while means the keeper is not moving it. */
const stateKey = (t: Table | null, a: Assignment | null) =>
  t ? [a?.epoch, t.epoch, t.phase, t.seatsOpen, t.checkedIn.join(), t.seedReady, t.reqPending, t.reqCount, t.startSlot, t.dirty].join("|") : "none";

const SLOT_EVERY_MS = 2_000;
const TICK_MS = 1_000;
const ASSIGNMENT_POLL_MS = 500;

export interface BurstDriverDeps {
  id: string;
  signer: ChainSigner;
  /** The Player's Account key (the submitter lock is per Account). */
  accountKey: string | null;
  /** The auth token for the sponsor (the relayer pays the Match's end-of-Match send, so a Player with no SOL still sees the result). */
  getToken: GetToken;
  chain: BlockBurstChain;
  fetchMatch(id: string, me: ReturnType<typeof BlockPuzzleChain.coreAccount>): Promise<ChainMatch | null>;
  /** Called once when the Match is seen settled or refunded. */
  onSettled?(): void;
  /** Every send, for the page's receipts and the timing script. */
  onTx?(label: string, layer: "base" | "tee", sig: string): void;
  /** Every stage the reads proposed, before the tracker holds back one that would go backwards (the timing script records these). */
  onProposed?(stage: Stage, note: string | undefined): void;
}

/**
 * Drives one Block Burst Match for one Player, without a screen: the page (`useBurstMatch`) and the timing script both run
 * this. The keeper does the steps anyone may do; this does them when the table has not moved for a few seconds, so a Match
 * never waits on the keeper. Every step re-reads chain state, and a lost race is harmless.
 */
export class BurstDriver {
  view: BurstView = initialBurstView();
  private readonly listeners = new Set<(v: BurstView) => void>();
  private readonly mk: ReturnType<typeof matchAddressOf>;
  /** Chunks and close_match once the result is fixed; repeating it on every poll is safe. */
  private readonly finisher: (() => Promise<unknown>) | null;
  private readonly progress;

  /** The rollup's time for the start window, which is a time and not a slot. */
  private readonly time = new ChainClock(async () => readClockAccount(await this.d.chain.teeConnection(this.p)), BLOCK_BURST_PROGRAM_ID.toBase58());
  private stopWaking: (() => void) | null = null;

  private working = false;
  /** A push or a deadline arrived while a tick was running: run one more as soon as it ends. */
  private again = false;
  private wakes = new Set<ReturnType<typeof setTimeout>>();
  private assignWake: ReturnType<typeof setTimeout> | null = null;
  private assign: Assignment | null = null;
  private tableRef: Table | null = null;
  private tableAt = 0;
  private baseRef: Table | null = null;
  private clockRef: SlotClock | null = null;
  private boardRef: OwnBoard | null = null;
  private matchRef: ChainMatch | null = null;
  private matchAt = 0;
  private keyRef = { key: "", since: 0 };
  private lastTry: Partial<Record<Step["kind"], number>> = {};
  private submitter: BurstSubmitter | null = null;
  private lock: SubmitterLock | null = null;
  private beginning = false;
  private settledSeen = false;
  /** The Match account is closed (its last read said the chunks were still paying). */
  private gone = false;
  private paidOut = false;
  private closingSince = 0;
  private commitSince = 0;
  private failures = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private stopFeed: (() => void) | null = null;
  private watchedFor = "";
  private stopped = false;
  /** Counts start() calls: work begun before a stop must not land in the next run. */
  private run = 0;

  constructor(private d: BurstDriverDeps) {
    this.mk = matchAddressOf(d.id);
    const mk = this.mk;
    this.finisher = mk ? createFinisher(() => finishMatchFree(d.signer, () => d.getToken(), mk)) : null;
    this.progress = matchProgress<ChainMatch, Stage>(d.id);
  }

  private get p(): PlayerSigner {
    return this.d.signer as unknown as PlayerSigner;
  }

  /** The page re-renders with a new signer object or callback for the same Match and wallet: later sends use them. */
  update(next: Partial<Pick<BurstDriverDeps, "signer" | "accountKey" | "getToken" | "onSettled">>) {
    this.d = { ...this.d, ...next };
  }

  // -- view ------------------------------------------------------------------------------------------

  /** For `useSyncExternalStore`: stable functions, and a view that is replaced (never mutated) on every change. */
  readonly subscribe = (fn: (v: BurstView) => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  readonly snapshot = (): BurstView => this.view;

  private set(fn: (v: BurstView) => BurstView) {
    const next = fn(this.view);
    if (next === this.view) return;
    this.view = next;
    for (const l of this.listeners) l(next);
  }

  private patch(p: Partial<BurstView>) {
    this.set((v) => ({ ...v, ...p }));
  }

  private patchStage(stage: Stage, p: Partial<BurstView> = {}) {
    this.d.onProposed?.(stage, p.note);
    this.patch({ ...p, stage: this.progress.stage(stage).stage });
  }

  private addSig(label: string, sig: string | undefined, layer: "base" | "tee") {
    if (sig) this.set((v) => (v.sigs.some((x) => x.sig === sig) ? v : { ...v, sigs: [...v.sigs, { label, sig, layer }] }));
  }

  // -- lifecycle -------------------------------------------------------------------------------------

  start() {
    this.stopped = false;
    this.run++;
    const chain = this.d.chain;
    // The moves are not receipts (there are dozens); `close` shares its name with Trading Duel's, so it is named for its table.
    chain.onTx = (label, layer, sig) => {
      this.d.onTx?.(label, layer, sig);
      if (label !== "play" && label !== "play_hidden") this.addSig(label === "close" ? "close_table" : label, sig, layer);
    };
    this.stopWaking = wakeOnReturn(this.time);
    this.timers.push(setInterval(() => void this.readClock(), SLOT_EVERY_MS));
    void this.readClock();
    setTimeout(() => void this.tick(), 0);
    this.timers.push(setInterval(() => void this.tick(), TICK_MS));
  }

  stop() {
    this.stopped = true;
    this.stopWaking?.();
    this.stopWaking = null;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const w of this.wakes) clearTimeout(w);
    this.wakes.clear();
    if (this.assignWake) clearTimeout(this.assignWake);
    this.assignWake = null;
    this.stopFeed?.();
    this.stopFeed = null;
    this.d.chain.onTx = undefined;
    this.submitter?.stop();
    this.submitter = null;
    this.lock?.release();
    this.lock = null;
    this.beginning = false;
    this.watchedFor = "";
    this.assign = null;
  }

  // -- the clock: the rollup's slot, read every 2 s and run forward in between ------------------------

  private async readClock() {
    if (this.stopped || !this.assign) return;
    try {
      const at = performance.now();
      const slot = await this.d.chain.currentSlot(this.p);
      if (this.stopped) return;
      this.clockRef = mergeClock(this.clockRef, sampleClock(slot, at));
      this.set((v) => (v.clock === this.clockRef ? v : { ...v, clock: this.clockRef, reconnecting: false }));
    } catch {
      this.set((v) => (v.reconnecting ? v : { ...v, reconnecting: true }));
    }
  }

  // -- the table: websocket with a polling fallback --------------------------------------------------

  private watch(a: Assignment) {
    const key = a.address.toBase58();
    if (this.watchedFor === key) return;
    this.watchedFor = key;
    const run = this.run;
    void this.d.chain
      .watchTable(
        this.p,
        a,
        (t) => {
          if (!tableOf(a, t)) return;
          this.tableRef = t;
          this.tableAt = now();
          this.set((v) => ({ ...v, table: t, reconnecting: false }));
          // The rollup just changed what the driver decides on: act on it now rather than at the next tick. (Scores change
          // the table all through the run; they decide nothing.)
          if (stateKey(t, a) !== this.keyRef.key.replace("|b", "")) void this.tick();
        },
        () => this.set((v) => (v.reconnecting ? v : { ...v, reconnecting: true })),
      )
      .then((stop) => {
        if (this.stopped || run !== this.run) stop();
        else this.stopFeed = stop;
      })
      .catch(() => undefined);
  }

  // -- the driver ------------------------------------------------------------------------------------

  private async startRun(a: Assignment, t: Table, seat: 0 | 1, board: OwnBoard) {
    if (this.submitter || this.beginning) return;
    this.beginning = true;
    const gen = this.run;
    try {
      const l = await acquireSubmitterLock(this.d.id, this.d.accountKey ?? this.p.publicKey.toBase58());
      if (this.stopped || gen !== this.run) {
        l.release();
        return;
      }
      this.lock = l;
      if (!l.held) {
        this.patch({ elsewhere: true });
        return;
      }
      const chain = this.d.chain;
      const startCount = board.moves;
      // The reconnect: the Seed and the move log rebuild the run exactly as the chain holds it.
      const resume = resumeState(board);
      const sub = new BurstSubmitter(
        {
          send: (moves, expected, hidden, beat) => chain.play(this.p, this.tableRef ?? t, seat, board.pass, expected, moves, hidden, beat),
          movesOnChain: async () => (await chain.readOwnBoard(this.p, a, seat).catch(() => null))?.moves ?? null,
          slot: () => (this.clockRef ? slotNow(this.clockRef, performance.now()) : 0),
          paceLimit: (slot) => paceLimit(this.tableRef ?? t, seat, slot),
        },
        { startCount, freezeSlot: t.startSlot + FREEZE_OFFSET_SLOTS },
      );
      this.submitter = sub;
      const run: MatchRun = {
        seed: board.seed,
        entry: this.matchRef?.entry ?? 0,
        win: winOf(this.matchRef?.entry ?? 0, this.matchRef?.challenge ?? false),
        resume: startCount > 0 ? resume : undefined,
        remainingMs: () => (this.tableRef && this.clockRef ? runRemainingMs(this.tableRef, this.clockRef, performance.now()) : 0),
        onMove: (m) => sub.push(m),
        onEnd: () => {
          this.patch({ ownOver: true });
          void sub.finish().then(() => {
            if (sub.error) this.patch({ error: `Some moves were not accepted: ${errText(sub.error)}` });
          });
        },
      };
      this.patch({ run, elsewhere: false });
    } finally {
      this.beginning = false;
    }
  }

  /** The Match as it ended, from tesoro_core's settlement receipt; Fees and Gemas are worked out from its terms, as before the history has the row. */
  private async closedFromReceipt(last: ChainMatch): Promise<ChainMatch | null> {
    try {
      const r = await (this.d.chain.tesoro.account as Record<string, { fetchNullable(a: PublicKey): Promise<{ receipt?: { kind?: Record<string, { winner?: number }> } } | null> }>).settlementReceipt.fetchNullable(settledPda(matchAddressOf(last.id)!));
      const kind = r?.receipt?.kind ? Object.keys(r.receipt.kind)[0] : null;
      if (!kind) return null;
      const won = kind === "win" ? (r?.receipt?.kind?.win?.winner ?? null) : null;
      return { ...last, status: kind === "win" || kind === "draw" ? "settled" : "refunded", running: null, fixed: undefined, winner: won === 0 ? "opener" : won === 1 ? "joiner" : null };
    } catch {
      return null;
    }
  }

  /** The result is fixed: the run is over. `onSettled` (the page refreshes the Player's Gemas) waits for the last chunk. */
  private async settle(m: ChainMatch) {
    if (m.running) void this.finisher?.();
    if (!this.settledSeen) {
      this.settledSeen = true;
      this.submitter?.stop();
      this.submitter = null;
      this.lock?.release();
      setCommitPending(m.id, false);
    }
    if ((m.running === null || this.gone) && !this.paidOut) {
      this.paidOut = true;
      this.d.onSettled?.();
    }
  }

  private async step() {
    const { chain, signer, id } = this.d;
    const p = this.p;
    const mk = this.mk;
    if (mk === null) return;
    const me = accountOfSigner(signer);
    // Read the Match every tick until it is fully done: the result is shown as soon as the chain has fixed it, and the Match
    // is read again until the last chunk has paid it out and its account is closed (then the history has the final numbers).
    const paying = !!this.matchRef && this.matchRef.running !== null && !this.gone;
    if (!this.matchRef || now() - this.matchAt > 2_500 || this.settledSeen === false || paying) {
      let fresh = await this.d.fetchMatch(id, me);
      // Nothing to read once the account is closed and the history has no row yet: the last read stands, and the Match is done.
      if (fresh === null && this.matchRef?.running) this.gone = true;
      // This page never saw the settle run (a tab in the background, a slow device) and the account is gone: the settlement
      // receipt, which outlives the account, still names how the Match ended.
      if (fresh === null && this.matchRef && this.matchRef.status === "active" && !resultOf(this.matchRef) && this.matchRef.sides[1]) {
        fresh = await this.closedFromReceipt(this.matchRef);
        if (fresh) this.gone = true;
      }
      this.matchRef = this.progress.match(fresh);
      this.matchAt = now();
    }
    const m = this.matchRef;
    this.patch({ match: m, refundable: !!m && m.status === "active" && !resultOf(m) && this.time.now() / 1000 > m.deadline });
    if (!m) return this.patchStage("notfound");
    if (m.seat === null) return this.patchStage("spectator");
    const seat = m.seat;
    if (m.status === "open") return this.patchStage("waiting", { seat });

    // Active or finished: the table the operator bound this Match to.
    if (!this.assign) {
      const a = await chain.readAssignment(mk);
      if (a) {
        this.assign = a;
        this.patch({ assignment: a });
        this.watch(a);
      }
    }
    const a = this.assign;
    // Joined, and the operator has not bound a table yet: look twice a second, not once (the table is the next thing to happen).
    if (!a && m.status === "active" && !resultOf(m) && !this.assignWake) {
      this.assignWake = setTimeout(() => {
        this.assignWake = null;
        void this.tick();
      }, ASSIGNMENT_POLL_MS);
    }

    const fixed = resultOf(m);
    if (fixed) {
      if (a && !this.baseRef) {
        this.baseRef = await chain.readTableOnBase(a).catch(() => null);
        const log = this.baseRef ? runLogOf(this.baseRef, m.address, a.epoch) : null;
        const tb = this.baseRef && tableOf(a, this.baseRef) ? this.baseRef : null;
        this.patch({ table: tb ?? this.tableRef, reason: log?.reason ?? tb?.reason ?? null, result: sessionFromTable(this.baseRef, m.address, a.epoch) });
      }
      this.patchStage("settled", { seat, commit: null });
      return void (await this.settle(m));
    }

    if (!a) {
      const cancelling = isCancelling(m);
      this.patchStage(cancelling ? "cancelling" : "table", { seat });
      if (cancelling) {
        // A cancelled Match pays the entry back in chunks; the page sends them, as for a result (ticket 61).
        if (m.running) void this.finisher?.();
        return;
      }
      // Joined, and no table in TABLE_WAIT_SECS: the Game refunds it, and any participant's page sends that (ticket 58).
      const s = nextStep({ seat, status: m.status, assignment: null, table: null, baseTable: null, slot: 0, nowS: this.time.now() / 1000, startClosed: false, deadline: m.deadline, board: null, stalledMs: 0 });
      if (s.kind === "refundUntabled" && now() - (this.lastTry.refundUntabled ?? 0) >= (MIN_GAP_MS.refundUntabled ?? 0)) {
        this.lastTry.refundUntabled = now();
        let sig: string | undefined;
        try {
          await finalizeAndFinishFree(this.d.signer, () => this.d.getToken(), mk, async () => (sig = await refundUntabledFree(chain, this.d.signer, () => this.d.getToken(), mk)));
          this.addSig("refund", sig, "base");
        } catch (e) {
          // The other page (or the sweep) refunded it first, or a table was assigned in the meantime: the next read shows which.
          if (!/NotUntabled|already in use|AccountNotInitialized/i.test(String(e)) && ++this.failures >= 3) throw e;
        }
      }
      return;
    }

    this.time.sync();
    // The table: the websocket's copy when it is fresh, else a read.
    let t = this.tableRef && now() - this.tableAt < 1_500 ? this.tableRef : null;
    if (!t) {
      const read = await chain.readTable(p, a).catch(() => null);
      if (read && (tableOf(a, read) || atNextEpoch(a, read) || (read.phase === TABLE_PHASE.idle && atAssignedEpoch(a, read)) || read.epoch > a.epoch)) {
        // A table one epoch behind still holds the previous Match: begin_match clears it, but it is not this Match's table to show.
        // An idle table at the assigned epoch is this Match's table that begin_match has not named yet.
        // A table past the Match's epoch moved on: the result (a refund, when the Match never began) is in base's ring (ticket 59).
        t = read;
        this.tableRef = read;
        this.tableAt = now();
        this.patch(tableOf(a, read) ? { table: read, reconnecting: false } : { reconnecting: false });
      } else if (!read) {
        this.patch({ reconnecting: true });
      }
    }
    const slot = this.clockRef ? slotNow(this.clockRef, performance.now()) : null;
    if (t && slot === null && !this.clockRef) {
      const at = performance.now();
      this.clockRef = sampleClock(await chain.currentSlot(p), at);
      this.patch({ clock: this.clockRef });
    }
    const slotNowV = this.clockRef ? slotNow(this.clockRef, performance.now()) : 0;

    // Own Board: needed to begin, and to resume after a reload.
    if (t && tableOf(a, t) && t.seatsOpen && !this.boardRef?.began && ["getReady", "running", "frozen", "grace"].includes(phaseAt(t, slotNowV))) {
      this.boardRef = await chain.readOwnBoard(p, a, seat).catch(() => null);
    }

    // Once the table is closed, the base layer's committed copy is what `finalize` reads.
    let baseTable = this.baseRef;
    if (t && t.phase === TABLE_PHASE.closed && !t.dirty && (!baseTable || !tableOf(a, baseTable))) {
      baseTable = await chain.readTableOnBase(a).catch(() => null);
      this.baseRef = baseTable;
    } else if (t && !tableOf(a, t) && !atNextEpoch(a, t)) {
      baseTable = await chain.readTableOnBase(a).catch(() => null);
      this.baseRef = baseTable;
    }

    // How long the table has been in this state, as this page sees it. Base showing the committed result is part of it: the
    // opener's turn for `finalize` counts from the moment the commit lands, not from when the rollup's table last moved.
    const committedOnBase = !!baseTable && !!tableOf(a, baseTable) && baseTable.phase === TABLE_PHASE.closed && !baseTable.dirty;
    const key = stateKey(t, a) + (committedOnBase ? "|b" : "");
    if (this.keyRef.key !== key) {
      this.keyRef = { key, since: now() };
      // The opener's turn for a step anyone may do comes this long after the table settles; no tick is due then.
      this.wakeIn(STEP_IN_MS + OPENER_EXTRA_MS + 50);
    }
    const stalledMs = now() - this.keyRef.since;

    const s = nextStep({ seat, status: resultOf(m) ?? m.status, assignment: a, table: t, baseTable: baseTable ?? null, slot: slotNowV, nowS: this.time.now() / 1000, startClosed: this.time.passed(a.startDeadline), deadline: m.deadline, board: this.boardRef, stalledMs });

    // The stage the Player sees.
    const phase = t ? phaseAt(t, slotNowV) : null;
    const reason = t && t.phase === TABLE_PHASE.closed ? t.reason : null;
    const behind = !!t && !!a && atNextEpoch(a, t);
    const stage = tableStage({ hasTable: !!t, running: s.kind === "run", phase, closed: !!t && t.phase === TABLE_PHASE.closed, began: !!this.boardRef?.began, behind });
    const moved = !!t && !tableOf(a, t) && !behind && !(t.phase === TABLE_PHASE.idle && atAssignedEpoch(a, t));
    if (s.kind === "wait" && s.why === "unbegun") this.patchStage("setup", { seat, note: UNBEGUN_NOTE });
    else if (moved) this.patchStage("closing", { seat, note: "" });
    else this.patchStage(stage, behind ? { seat, note: startNote(!!t && t.phase === TABLE_PHASE.closed) } : reason === null ? { seat, note: "" } : { seat, reason, note: "" });
    if (stage === "closing" && !this.closingSince) this.closingSince = now();
    if (t && !moved && t.phase === TABLE_PHASE.closed && t.dirty && !this.commitSince) this.commitSince = now();
    if (this.commitSince) {
      const cp = commitPhase(this.commitSince, now());
      this.set((v) => (v.commit?.phase === cp ? v : { ...v, commit: { phase: cp, won: false } }));
    }

    if (s.kind === "wait" || s.kind === "done") return;
    if (s.kind === "run") {
      if (!this.submitter && !this.beginning && this.boardRef?.began && t) await this.startRun(a, t, seat, this.boardRef);
      return;
    }
    const gap = MIN_GAP_MS[s.kind] ?? 2_000;
    if (now() - (this.lastTry[s.kind] ?? 0) < gap) return;
    this.lastTry[s.kind] = now();
    if (!t) return;
    try {
      switch (s.kind) {
        case "beginMatch":
          await chain.beginMatch(p, a, t);
          break;
        case "seatPlayers":
          await chain.seatPlayers(p, a);
          break;
        case "checkIn":
          await chain.checkIn(p, t);
          break;
        case "requestSeed":
          await chain.requestSeed(p, a);
          break;
        case "start":
          await chain.start(p, a);
          break;
        case "begin": {
          await chain.begin(p, t, seat);
          this.boardRef = await chain.readOwnBoard(p, a, seat).catch(() => null);
          break;
        }
        case "close":
          await chain.close(p, a);
          break;
        case "commitTable":
          await chain.commitTable(p, a);
          break;
        case "finalize": {
          let sig: string | undefined;
          await finalizeAndFinishFree(this.d.signer, () => this.d.getToken(), this.mk!, async () => (sig = await finalizeFree(chain, this.d.signer, () => this.d.getToken(), a)));
          this.addSig("finalize", sig, "base");
          break;
        }
      }
      this.failures = 0;
    } catch (e) {
      if (s.kind === "beginMatch" && this.time.refused(e, a.startDeadline)) return;
      // Another page (or the keeper) did this step first: the table has moved on. Anything else counts.
      if (/WrongPhase|ResetTooEarly|NotCommitted|RingFull|AlreadyCheckedIn|AlreadyBegan|SeatsOpen|SeedRequestNotDue|NotDirty|AlreadyFinalized|already in use|insufficient|Attempt to debit/i.test(String(e))) return;
      if (++this.failures >= 3) throw e;
    }
  }

  private wakeIn(ms: number) {
    const w = setTimeout(() => {
      this.wakes.delete(w);
      void this.tick();
    }, ms);
    this.wakes.add(w);
  }

  /** One pass of the driver; the screen and the script call it every second, and the rollup's pushes call it too. */
  async tick() {
    if (this.stopped) return;
    if (this.working) {
      this.again = true;
      return;
    }
    this.working = true;
    try {
      await this.step();
      this.set((v) => (v.error && !v.error.startsWith("Some moves") ? { ...v, error: null } : v));
    } catch (e) {
      this.patch({ error: errText(e) });
    } finally {
      this.working = false;
      if (this.again && !this.stopped) {
        this.again = false;
        void this.tick();
      }
    }
  }
}
