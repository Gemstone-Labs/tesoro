"use client";

import { useAuth } from "@/lib/auth/context";
import { finalizeFree, refundUntabledFree, refundWhenUntabled } from "@/lib/chain/game-finalize";
import { finalizeAndFinishFree, finishMatchFree } from "@/lib/chain/finish-match-client";
import { createFinisher, type Finisher } from "@/lib/chain/finish-match";
import { closedWhileSeen } from "@/lib/chain/closed-while-seen";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { accountOfSigner, type ChainSigner } from "@/games/block-puzzle/chain";
import { getHoldem } from "@/lib/chain/client";
import { matchAddressOf } from "@/lib/chain/match-id";
import { matchProgress } from "@/lib/chain/match-progress";
import { UNBEGUN_NOTE, setupNote } from "@/lib/chain/match-status";
import { fetchMatch, type ChainMatch } from "@/lib/chain/read";
import {
  HOLDEM_PROGRAM_ID,
  NO_WINNER,
  PHASE,
  STATUS,
  TABLE_PHASE,
  canFinalizeTable,
  slotOf,
  tableOf,
  type Action,
  type Assignment,
  type PlayerSigner,
  type Table,
} from "./chain";
import { commitPhase, setCommitPending, type CommitState } from "@/lib/chain/commit-pending";
import { deviceNow } from "@/lib/chain/chain-clock";
import { LostReplyError } from "@/lib/chain/tee-sender";
import { useChainClock } from "@/lib/chain/useChainClock";
import { plainError } from "@/lib/errors";
import { moveCounted, turnKey, type LastMove } from "./lost-move";
import { madeAfter, timeoutClaimDue } from "./timeout";
import { closedStreetId, owesReveal, readOrder, revealPacer, sendReveal, sharedReveal } from "./reveal";
import { absenceLine } from "@/lib/absence-copy";
import { atAssignedEpoch } from "@/lib/chain/table-epoch";
import { atNextEpoch, startNote } from "@/lib/chain/table-clean";

/** Where a Hold'em Match is in its life, read from chain. */
export type Stage =
  | "loading"
  | "notfound"
  | "spectator"
  | "waiting"
  /** Active in tesoro_core; the table is being created, moved to the rollup and started. */
  | "setup"
  | "live"
  /** Over or cancelled; the table is being committed back and settled. */
  | "closing"
  | "settled";

export interface HoldemView {
  stage: Stage;
  match: ChainMatch | null;
  seat: 0 | 1 | null;
  /** The public table from the private rollup (the committed one once the Match is settled). */
  table: Table | null;
  /** Your own hole cards for the hand in `handNo`, read with your TEE token. */
  hole: { handNo: number; cards: [number, number] } | null;
  note: string;
  error: string | null;
  sigs: { label: string; sig: string; layer: "base" | "tee" }[];
  busy: string | null;
  /** The Player's last move, on which turn (`turnKey`), while there is something to say about it. */
  lastMove: { turn: string; is: LastMove } | null;
  /** The tesoro_core refund deadline passed on an unfinished Match. */
  refundable: boolean;
  /** The result is in and waiting to be committed to the chain (the Match is over, the rollup has not handed it back). */
  commit: CommitState | null;
  /** How far the rollup's clock runs ahead of this browser's, ms (add it to `Date.now()`). */
  clockOffsetMs: number;
}

const errText = plainError;
const now = deviceNow;

/**
 * A key that changes whenever anything a Player can see changes. A check that closes a street moves no chip, no turn and no
 * deadline: only `revealOwed` and `closedSlot` say it happened.
 */
export function tableKey(t: Table): string {
  return [t.status, t.tablePhase, t.seatsOpen, t.checkedIn, t.dirty, t.reqPending, t.vrfReady, t.handNo, t.phase, t.toAct, t.deadline, t.stacks, t.bets, t.committed, t.board, t.lastHand.handNo, t.winner, t.missed, t.revealOwed, t.closedSlot].join("|");
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long the Player who does not settle at once waits before settling a still-open Match. */
const FINALIZE_GRACE_MS = 20_000;
/** How long the Player who does not act at once waits before doing a step either Player may do. */
const GRACE_MS = 15_000;

/**
 * Drives one Hold'em Match for one Player: reads the table from the private rollup, and does
 * every step that is not a betting decision (create and delegate the table, start it, per-hand
 * entropy + VRF + deal, close and settle). Both Players' clients run the same driver; steps that
 * either Player may do are tried by one client first and by the other after a grace period, and
 * a lost race is harmless because each step re-reads chain state.
 */
export function useHoldemMatch(id: string | null, signer: ChainSigner | null, onSettled?: () => void) {
  const { getAccessToken } = useAuth();
  // A ref keeps the token getter out of the effect dependencies: the Match loop must not restart when auth re-renders.
  const tokenRef = useRef(getAccessToken);
  useEffect(() => {
    tokenRef.current = getAccessToken;
  }, [getAccessToken]);
  const [view, setView] = useState<HoldemView>({
    stage: "loading",
    match: null,
    seat: null,
    table: null,
    hole: null,
    note: "",
    error: null,
    sigs: [],
    busy: null,
    lastMove: null,
    refundable: false,
    commit: null,
    clockOffsetMs: 0,
  });
  const patch = useCallback((p: Partial<HoldemView>) => setView((v) => ({ ...v, ...p })), []);

  const working = useRef(false);
  const stage = useRef<Stage>("loading");
  const seatRef = useRef<0 | 1 | null>(null);
  const holeHand = useRef(-1);
  const activeSince = useRef(0);
  const closingSince = useRef(0);
  const lastCommit = useRef(0);
  const lastClaim = useRef(0);
  const commitSince = useRef(0);
  const commitFailures = useRef(0);
  const contributedHand = useRef(0);
  const contributedAt = useRef(0);
  const lastVrf = useRef(0);
  const settledSeen = useRef(false);
  const finalRead = useRef(false);
  const assignRef = useRef<Assignment | null>(null);
  const untabledTry = useRef(0);
  const failures = useRef(0);

  const mk = useMemo(() => (id === null ? null : matchAddressOf(id)), [id]);
  // Chunks and close_match for a Match whose result is committed; any Player's page may send them, the safety sweep covers the rest.
  const finisher = useRef<{ key: string; run: Finisher } | null>(null);
  const p = useMemo(() => (signer ? (signer as unknown as PlayerSigner) : null), [signer]);
  const clock = useChainClock(p, getHoldem, HOLDEM_PROGRAM_ID);

  // Every stage goes through the tracker: a late or missing read never moves the screen back.
  const progress = useMemo(() => matchProgress<ChainMatch, Stage>(id), [id]);
  const setStage = useCallback(
    (s: Stage, note = "") => {
      if (progress.stage(s, note).held) return;
      stage.current = s;
      setView((v) => (v.stage === s && v.note === note ? v : { ...v, stage: s, note }));
    },
    [progress],
  );

  const addSig = useCallback((label: string, sig: string | undefined, layer: "base" | "tee") => {
    if (sig) setView((v) => (v.sigs.some((x) => x.sig === sig) ? v : { ...v, sigs: [...v.sigs, { label, sig, layer }] }));
  }, []);

  // Table reads reach the screen through the pacer: what a reveal brought waits for the pause before the cards turn.
  const pacer = useMemo(() => revealPacer<Table>((t) => setView((v) => ({ ...v, table: t })), tableKey), []);
  useEffect(() => pacer.stop, [pacer]);
  const onScreen = useRef<Table | null>(null);
  useEffect(() => {
    onScreen.current = view.table;
  }, [view.table]);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => void (left.current = true);
  }, []);
  // The driver, the reader and a decision read the table on their own: an older answer that arrives late is dropped.
  const order = useMemo(() => readOrder(), []);
  const applyTable = useCallback(
    (t: Table, seq: number) => {
      if (order.accept(t, seq)) pacer.apply(t);
    },
    [order, pacer],
  );
  /** Reads the table and shows it unless a newer read is already on screen. */
  const readShown = useCallback(
    async (a: Assignment): Promise<Table | null> => {
      if (!p) return null;
      const seq = order.begin();
      const t = await getHoldem().readTable(p, a);
      if (t && tableOf(a, t)) applyTable(t, seq);
      return t;
    },
    [p, order, applyTable],
  );

  /** The reveal of a closed street: one in flight whoever asked, sent again when it lands in the slot the street closed in. */
  const reveals = useMemo(
    () =>
      sharedReveal<Assignment>(async (a) => {
        if (!p) return;
        const hd = getHoldem();
        await sendReveal({ reveal: () => hd.reveal(p, a), read: () => readShown(a), sleep });
      }),
    [p, readShown],
  );
  /** Starts the reveal `t` is owed and does not wait for it: nothing on the page depends on its confirmation. */
  const reveal = useCallback(
    (a: Assignment, t: Table) => {
      if (owesReveal(t) && tableOf(a, t)) reveals.kick(closedStreetId(t), a);
    },
    [reveals],
  );

  // Every confirmed step of this Match, with its layer, for the Transactions list.
  useEffect(() => {
    const hd = getHoldem();
    hd.onTx = (label, layer, sig) => addSig(label, sig, layer);
    return () => {
      hd.onTx = undefined;
    };
  }, [addSig]);

  // -- the driver (sequential; one step per tick) --------------------------------------------

  /**
   * Settles from the committed table once base has the result. One Player settles at once (the winner; seat 0 for a refund), the
   * other waits and settles only if the Match is still open then, so the loser of a race does not burn a fee.
   */
  const settle = useCallback(
    async (a: Assignment, seat: 0 | 1, t: Table | null) => {
      if (!p || !signer || id === null || mk === null) return;
      const hd = getHoldem();
      if (!closingSince.current) closingSince.current = now();
      const refund = !t || t.status === STATUS.cancelled || t.winner === NO_WINNER;
      const mine = refund ? seat === 0 : t!.winner === seat;
      if (!mine && now() - closingSince.current < FINALIZE_GRACE_MS) return;
      const base = await hd.readTableOnBase(a);
      if (!base || !canFinalizeTable(base, a, clock.now() / 1000)) return;
      setView((v) => (v.commit ? { ...v, commit: null } : v));
      try {
        await finalizeAndFinishFree(signer, () => tokenRef.current(), mk, () => finalizeFree(hd, signer, () => tokenRef.current(), a));
      } catch (e) {
        // The other Player may have settled it in the same moment.
        const again = await fetchMatch(id, accountOfSigner(signer));
        if (again && (again.status === "settled" || again.status === "refunded")) return;
        if (++failures.current >= 3) throw e;
      }
    },
    [p, signer, id, mk, clock],
  );

  const step = useCallback(async () => {
    if (!p || !signer || id === null || mk === null) return;
    const hd = getHoldem();
    const me = accountOfSigner(signer);
    const fresh = await fetchMatch(id, me);
    let m = progress.match(fresh);
    // The account closed and the history row is not written yet: base's committed table already says how it ended.
    if (!fresh && m) {
      const seenAssignment = assignRef.current;
      const base = seenAssignment ? await hd.readTableOnBase(seenAssignment).catch(() => null) : null;
      m = closedWhileSeen(m, base && seenAssignment ? { canFinalize: canFinalizeTable(base, seenAssignment, clock.now() / 1000), outcome: slotOf(base, seenAssignment.tesoroMatch, seenAssignment.epoch)?.outcome ?? null } : null) ?? m;
    }
    setView((v) => ({ ...v, match: m, refundable: !!m && m.status === "active" && clock.now() / 1000 > m.deadline }));
    if (!m) return setStage("notfound");
    if (m.seat === null) return setStage("spectator");
    const seat = m.seat;
    seatRef.current = seat;
    setView((v) => (v.seat === seat ? v : { ...v, seat }));
    if (m.status === "open") return setStage("waiting");
    if (m.running || m.status === "settled" || m.status === "refunded") {
      if (finisher.current?.key !== mk.toBase58()) finisher.current = { key: mk.toBase58(), run: createFinisher(() => finishMatchFree(signer, () => tokenRef.current(), mk)) };
      void finisher.current.run();
    }
    if (m.status === "settled" || m.status === "refunded") {
      setStage("settled");
      // Settlement is final for the board: a rollup read still under way, and cards still waiting out the pause, are
      // dropped, so nothing can replace the final board read from base below.
      order.close();
      pacer.stop();
      if (!finalRead.current) {
        // `finalize` closed the Assignment: the one this page saw while the Match ran names the table, which shows this Match
        // only until the table runs its next one. A read that fails is made again on the next tick.
        try {
          const a = assignRef.current ?? (await hd.readAssignment(mk!));
          const t = a ? await hd.readTableOnBase(a) : null;
          finalRead.current = true;
          if (a && t && tableOf(a, t)) setView((v) => ({ ...v, table: t }));
        } catch {
          // base did not answer: the result is still announced below, and the board follows
        }
      }
      if (!settledSeen.current) {
        settledSeen.current = true;
        setCommitPending(id, false);
        onSettled?.();
      }
      return;
    }

    // Active: the operator binds the Match to a table; then the table begins it, seats the Players and both check in.
    if (!activeSince.current) activeSince.current = now();
    // The joiner does the steps either Player may do; the opener steps in if that stalls.
    const late = now() - activeSince.current >= (seat === 1 ? 0 : 12_000);
    const a = await hd.readAssignment(mk!);
    if (!a) {
      setStage("setup", setupNote(m));
      // Joined, and no table in five minutes: the Game refunds it, from either Player's page (ticket 58).
      await refundWhenUntabled(m, clock.now(), untabledTry, () => finalizeAndFinishFree(signer, () => tokenRef.current(), mk, () => refundUntabledFree(hd, signer, () => tokenRef.current(), mk)));
      return;
    }
    assignRef.current = a;
    const seq = order.begin();
    clock.sync();
    const t = await hd.readTable(p, a);
    if (t) clock.atLeast(madeAfter(t));
    const ahead = clock.aheadMs();
    setView((v) => (Math.abs(v.clockOffsetMs - ahead) < 250 ? v : { ...v, clockOffsetMs: ahead }));
    if (!t) return setStage("setup", "Setting up the Match");
    // An idle table receives its Match key in begin_match, after the Assignment exists.
    if (t.tablePhase === TABLE_PHASE.idle && atAssignedEpoch(a, t)) {
      setStage("setup", "Starting the Match");
      if (late && !clock.passed(a.startDeadline)) await hd.beginMatch(p, a, t).catch((e) => void clock.refused(e, a.startDeadline));
      return;
    }
    // The previous Match settled and the table is not reset yet: begin_match resets it once it may (30 s after the
    // result), so an early or failed try is quietly repeated on the next read.
    if (atNextEpoch(a, t)) {
      // After the start window it can no longer begin there: the refund comes once the table moves past its epoch (ticket 59).
      setStage("setup", clock.passed(a.startDeadline) ? UNBEGUN_NOTE : startNote(t.tablePhase === TABLE_PHASE.over));
      if (late && !clock.passed(a.startDeadline)) await hd.beginMatch(p, a, t).catch((e) => void clock.refused(e, a.startDeadline));
      return;
    }
    if (!tableOf(a, t)) {
      // The table has been wiped for its next Match: the result lives in the committed ring.
      setStage("closing", "Saving the result");
      return settle(a, seat, null);
    }
    applyTable(t, seq);
    if (t.tablePhase === TABLE_PHASE.waiting) {
      if (clock.passed(t.startDeadline) || (t.checkedIn[seat] && clock.claimable(t.startDeadline))) {
        // Never both checked in: the Player who came wins, nobody coming is a no-show.
        setStage("setup", absenceLine(t.checkedIn, seat));
        if (seat === 1 || now() - activeSince.current > GRACE_MS) await hd.expireStart(p, a).catch(() => undefined);
        return;
      }
      if (!t.seatsOpen) {
        setStage("setup", "Creating your session");
        if (late) await hd.seatPlayers(p, a).catch(() => undefined);
        return;
      }
      if (!t.checkedIn[seat]) {
        setStage("setup", "Joining the Match");
        await hd.checkIn(p, a).catch((e) => {
          if (!clock.refused(e, t.startDeadline)) throw e;
        });
        return;
      }
      setStage("setup", "Waiting for your opponent");
      return;
    }

    if (t.tablePhase === TABLE_PHASE.live) {
      setStage("live");
      // A closed street comes first: nobody acts and no clock runs until its cards are shown. Either Player's page sends it.
      if (owesReveal(t)) return reveal(a, t);
      if (timeoutClaimDue(t, seat, clock.now(), lastClaim.current)) {
        // The opponent's clock ran out: claim it without waiting for a click (the button stays as a fallback).
        lastClaim.current = clock.now();
        // Read again first: a move made in the last moment moves the deadline. The claim names the deadline it saw, so
        // the program refuses it if the clock moves once more before it lands.
        const fresh = await hd.readTable(p, a);
        if (fresh && tableOf(a, fresh) && timeoutClaimDue(fresh, seat, clock.now(), 0)) await hd.claimTimeout(p, a, fresh.deadline).catch(() => undefined);
        return;
      }
      if (t.phase === PHASE.shuffle) await shuffle(a, t, seat);
      return;
    }

    // Over: commit the public result, then settle from the committed ring.
    setStage("closing", "Saving the result");
    if (!closingSince.current) closingSince.current = now();
    const refund = t.status === STATUS.cancelled || t.winner === NO_WINNER;
    const mine = refund ? seat === 0 : t.winner === seat;
    if (t.dirty) {
      if (!mine && now() - closingSince.current < 15_000) return;
      if (now() - lastCommit.current < 10_000) return;
      lastCommit.current = now();
      try {
        await hd.commitTable(p, a);
        commitFailures.current = 0;
      } catch (e) {
        // The other Player committed first, or the commit is already in flight: only other errors count.
        if (!/NotDirty/.test(String(e)) && ++commitFailures.current >= 3) throw e;
        if (!/NotDirty/.test(String(e))) return;
      }
      if (!commitSince.current) commitSince.current = now();
      setCommitPending(id, true);
      setView((v) => ({ ...v, commit: { phase: "sending", won: mine } }));
      return;
    }
    if (commitSince.current) {
      const phase = commitPhase(commitSince.current, now());
      setView((v) => (v.commit?.phase === phase && v.commit.won === mine ? v : { ...v, commit: { phase, won: mine }, error: null }));
    }
    await settle(a, seat, t);

    async function shuffle(ref: Assignment, tb: Table, s: 0 | 1) {
      if (!p || id === null) return;
      // The secret is sent once per hand: a retry would send a second one, so the seat is asked first.
      if (contributedHand.current !== tb.handNo) {
        if (!(await hd.hasContributed(p, ref, s))) {
          await hd.contributeEntropy(p, ref, s, false);
        }
        contributedHand.current = tb.handNo;
        contributedAt.current = now();
        return;
      }
      if (tb.vrfReady) {
        await hd.deal(p, ref).catch(() => undefined);
        return;
      }
      // The request is made once per hand (the program refuses a second one): seat 1 asks, seat 0 only if that stalls.
      if (!tb.reqPending && (s === 1 || now() - contributedAt.current > 6_000) && now() - lastVrf.current > 5_000) {
        lastVrf.current = now();
        try {
          await hd.requestVrf(p, ref);
        } catch {
          // Refused until the other Player's secret is in, or the other Player asked first.
        }
      }
    }
  }, [p, signer, id, mk, clock, progress, setStage, applyTable, order, pacer, onSettled, settle, reveal]);

  const tick = useCallback(async () => {
    if (working.current) return;
    working.current = true;
    try {
      await step();
      setView((v) => (v.error ? { ...v, error: null } : v));
    } catch (e) {
      // The driver looks at the table before every step, so one whose reply was lost needs nothing from the Player.
      if (!(e instanceof LostReplyError)) patch({ error: errText(e) });
    } finally {
      working.current = false;
    }
  }, [step, patch]);

  /** The settled result is shown and the Match is closed away (or left to the keeper's sweep): the driver has nothing left to read. */
  const finishedHere = useCallback(
    () => stage.current === "settled" && finalRead.current && settledSeen.current && !!mk && finisher.current?.key === mk.toBase58() && finisher.current.run.finished,
    [mk],
  );

  useEffect(() => {
    if (!p || id === null || finishedHere()) return;
    const t = setInterval(() => void drive(), 1500);
    const first = setTimeout(() => void drive(), 0);
    async function drive() {
      await tick();
      if (finishedHere()) clearInterval(t);
    }
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [p, id, tick, finishedHere]);

  // -- the reader (fast, independent of the driver) -------------------------------------------

  useEffect(() => {
    if (!p || id === null) return;
    let stop = false;
    let busy = false;
    const poll = async () => {
      const seat = seatRef.current;
      const a = assignRef.current;
      if (busy || stop || seat === null || !a || !["live", "closing", "setup"].includes(stage.current)) return;
      busy = true;
      try {
        const hd = getHoldem();
        const seq = order.begin();
        const t = await hd.readTable(p, a);
        if (!t || stop || !tableOf(a, t)) return;
        applyTable(t, seq);
        // The reader is the first to see a closed street: it starts the reveal without waiting for the driver's base-layer reads.
        reveal(a, t);
        if (t.phase >= PHASE.preflop && t.phase <= PHASE.river && holeHand.current !== t.handNo) {
          const h = await hd.readOwnHole(p, a, seat);
          if (h && !stop) {
            holeHand.current = h.handNo;
            setView((v) => ({ ...v, hole: h }));
          }
        }
      } catch {
        // The driver reports persistent failures; a missed poll is retried.
      } finally {
        busy = false;
      }
    };
    const t = setInterval(() => void poll(), 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [p, id, mk, applyTable, order, reveal]);

  // -- Player decisions -----------------------------------------------------------------------

  const run = useCallback(
    async (label: string, fn: () => Promise<string | void>) => {
      patch({ busy: label, error: null, lastMove: null });
      try {
        const sig = await fn();
        // Rollup steps were logged by the client; this catches base-layer ones (refund).
        if (sig) addSig(label, sig, "base");
        const a = assignRef.current;
        if (p && id !== null && a) {
          const t = await readShown(a);
          if (t) reveal(a, t);
        }
      } catch (e) {
        // Only a timeout claim gets here: it names its deadline and the page claims by itself too, so a lost one needs no word.
        if (!(e instanceof LostReplyError)) patch({ error: errText(e) });
      } finally {
        patch({ busy: null });
      }
    },
    [p, id, patch, addSig, readShown, reveal],
  );

  /**
   * After every move: reads the table until it answers, and returns, which frees the buttons, only once that table is on screen. `act`
   * is pressed only on a table the Player has seen.
   */
  const lookAfterMove = useCallback(
    async (a: Assignment, before: Table | null, is: LastMove) => {
      const seat = seatRef.current;
      while (!left.current && stage.current !== "settled") {
        const t = await readShown(a).catch(() => null);
        // A confirmed move ended its turn: a table that still shows the turn was read too early.
        if (t && !(is === "confirmed" && before && turnKey(t) === turnKey(before))) {
          // This Player's decision closed the street: its page starts the reveal at once and does not wait for its confirmation.
          reveal(a, t);
          while (pacer.holding()) await sleep(50);
          patch({ lastMove: is === "unsure" && seat !== null && tableOf(a, t) && !moveCounted(before, t, seat) ? { turn: turnKey(t), is } : null });
          return;
        }
        if (before) patch({ lastMove: { turn: turnKey(before), is } });
        await sleep(1_000);
      }
    },
    [readShown, reveal, pacer, patch],
  );

  const act = useCallback(
    async (action: Action, label: string) => {
      const a = assignRef.current!;
      const before = onScreen.current;
      patch({ busy: label, error: null, lastMove: null });
      let is: LastMove = "confirmed";
      try {
        await getHoldem().act(p!, a, action);
      } catch (e) {
        is = e instanceof LostReplyError ? "unsure" : "refused";
        if (is === "refused") patch({ error: errText(e) });
      }
      await lookAfterMove(a, before, is);
      patch({ busy: null });
    },
    [p, patch, lookAfterMove],
  );
  const claimTimeout = useCallback(
    () =>
      run("claim_timeout", async () => {
        const a = assignRef.current!;
        // The same rule as the page's own claim, on a fresh read: the opponent's turn (or a stalled shuffle), past its
        // deadline. The claim names that read's deadline: if the opponent moves first, the program refuses it.
        const seat = seatRef.current;
        const t = await getHoldem().readTable(p!, a);
        if (t && seat !== null && tableOf(a, t) && timeoutClaimDue(t, seat, clock.now(), 0)) return getHoldem().claimTimeout(p!, a, t.deadline);
      }),
    [p, run, clock],
  );

  return { view, act, claimTimeout, tick, run };
}
