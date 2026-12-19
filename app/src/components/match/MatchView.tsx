"use client";

import { createContext, memo, useContext, useEffect, useState } from "react";
import { Notice } from "@/components/ui";
import { BlockPuzzleGame, type MatchRun } from "@/games/block-puzzle/BlockPuzzleGame";
import { ELSEWHERE_LINE, afterRunLine, needTableLine, resultLine } from "@/games/block-puzzle/burst-copy";
import { CHECKIN_SECS, REASON, TABLE_PHASE, phaseAt } from "@/games/block-puzzle/live-chain";
import { getReadySecs, slotNow } from "@/games/block-puzzle/live-clock";
import { stripOf } from "@/games/block-puzzle/opponent";
import { useBurstMatch, type BurstView } from "@/games/block-puzzle/useBurstMatch";
import { useAccount } from "@/lib/account";
import { useMatchSigner } from "@/lib/seat/useMatchSigner";
import { matchDelta, seatResult, settledOutcome } from "@/lib/chain/ledger";
import { winOf } from "@/lib/tournament/win";
import { resultOf } from "@/lib/chain/read";
import { parseMatchKey } from "@/lib/chain/match-id";
import { refundMatch } from "@/lib/chain/match-flow";
import { CANCELLING_NOTE, UNBEGUN_NOTE, delayedOf, unbegunLine } from "@/lib/chain/match-status";
import { useQueuePresence } from "@/lib/chain/usePresence";
import { useNowSecs } from "@/lib/chain/useNowSecs";
import { plainError } from "@/lib/errors";
import { BurstOpponentStrip } from "./BurstOpponentStrip";
import { MatchResult } from "./MatchResult";
import { MatchSpectate } from "./MatchSpectate";
import { MatchStage, MatchStageLoading, stageLoading, StageAction, type StageKind } from "./MatchStage";

/** Re-renders every `ms`, so the get-ready count and the check-in clock follow the rollup's slot clock. */
function useTicker(ms: number, on: boolean): number {
  const [t, setT] = useState(() => (typeof performance === "undefined" ? 0 : performance.now()));
  useEffect(() => {
    if (!on) return;
    const i = setInterval(() => setT(performance.now()), ms);
    return () => clearInterval(i);
  }, [ms, on]);
  return t;
}

interface LiveSlot {
  view: BurstView;
  closing: boolean;
  /** The table's slot now, 4 times a second. */
  slot: number;
}
const LiveRun = createContext<LiveSlot | null>(null);

function useLiveSlot(): LiveSlot {
  const live = useContext(LiveRun);
  if (!live) throw new Error("outside a live Block Burst run");
  return live;
}

/** Under the board: the opponent strip, following the table's clock 4 times a second. */
function RunPanel() {
  const { view, slot } = useLiveSlot();
  const strip = stripOf({ table: view.table, assigned: !!view.assignment, slot, seat: view.seat ?? 0, ownOver: view.ownOver });
  return (
    <div className="bpx-status">
      <BurstOpponentStrip account={view.match?.opponent ?? null} state={strip} />
      {view.reconnecting && <p className="note">Reconnecting…</p>}
      {view.error && <p className="status err" role="alert">{view.error}</p>}
    </div>
  );
}

/** Under your final score until the result is in: whether your opponent still has time. */
function RunOverNote() {
  const { view, closing, slot } = useLiveSlot();
  const { table, clock, commit } = view;
  return afterRunLine({ phase: table && clock ? phaseAt(table, slot) : null, tableClosed: closing || table?.phase === TABLE_PHASE.closed, commit });
}

// Built once: the board gets the same props on every page render, so the clock never re-renders it.
const RUN_PANEL = <RunPanel />;
const RUN_OVER_NOTE = <RunOverNote />;
const LiveBoard = memo(BlockPuzzleGame);

/**
 * The live run: one clock for the parts under the board. This re-renders every tick; the memoized board does not, only
 * the context's readers do.
 */
function LiveRunView({ view, run, closing }: { view: BurstView; run: MatchRun; closing: boolean }) {
  const perf = useTicker(250, true);
  const slot = view.clock ? slotNow(view.clock, perf) : 0;
  return (
    <LiveRun.Provider value={{ view, closing, slot }}>
      <LiveBoard run={run} overNote={RUN_OVER_NOTE} matchPanel={RUN_PANEL} />
    </LiveRun.Provider>
  );
}

/**
 * One Block Burst Match, driven by the table it runs on: waiting for an opponent, waiting for a table, check-in, the
 * Seed, the get-ready count, the 90 s run (both Players at once, the timer from the table's start slot), then the result.
 * Every step re-reads the chain, so a reload resumes where you were.
 */
export function MatchView({ matchId }: { matchId: string }) {
  const { auth, refresh, snapshot } = useAccount();
  const wallet = auth.signer;
  const nowSecs = useNowSecs();
  const id = parseMatchKey(matchId) ? matchId : null;
  // who plays this Match from this page: its seat key when this device holds it, else the wallet
  const { signer } = useMatchSigner(id);
  const me = snapshot?.accountKey.toBase58() ?? null;
  const { view } = useBurstMatch(id, signer, me, refresh);
  const { stage, match: m, seat, table, clock } = view;
  const [busy, setBusy] = useState<string | null>(null);
  const [refundError, setRefundError] = useState<string | null>(null);
  const [refundSig, setRefundSig] = useState<{ label: string; sig: string; layer: "base" | "tee" }[]>([]);
  const live = !!view.run && !!m && (stage === "playing" || stage === "closing");
  // The live run keeps its clock below the board (RunPanel, RunOverNote); the stages before it show it here.
  const perf = useTicker(250, !live && (stage === "setup" || stage === "getReady" || stage === "playing" || stage === "closing"));

  // The Queue lease: while you sit alone in the Queue the page tells the Queue it is here.
  useQueuePresence(m?.id ?? null, !!m && m.status === "open" && !m.challenge && m.seat === 0);

  if (id === null) return <Notice title="Match not found" body="That Match id is not valid." />;
  if (auth.status === "signed-out") return <MatchSpectate matchId={matchId} onSignIn={() => auth.openSignIn("Enter a Match")} />;
  if (!signer || !wallet) return <MatchStageLoading game="block-puzzle" me={me} step="Getting your wallet ready" />;
  if (stage === "loading") return stageLoading({ game: "block-puzzle", me, matchId });
  if (stage === "notfound") return <Notice title="Match not found" body="This Match doesn’t exist, or the link is incomplete." />;
  if (stage === "spectator") return <MatchSpectate matchId={matchId} />;

  if (live && view.run) {
    return (
      <div className="stack">
        <LiveRunView view={view} run={view.run} closing={stage === "closing"} />
      </div>
    );
  }

  const slot = clock ? slotNow(clock, perf) : 0;

  const mineIdx = (m?.seat ?? 0) as 0 | 1;
  const result = view.result ?? m?.session ?? null;

  if (stage === "settled" && m) {
    const draw = result?.result === "draw";
    const known = result ? (draw ? "draw" : seatResult({ session: result }, mineIdx)) : null;
    const delta = matchDelta(m);
    const outcome = resultOf(m) === "refunded" ? "refunded" : (known ?? settledOutcome(m, false) ?? "draw");
    const why = resultLine(view.reason, outcome);
    return (
      <MatchResult
        game="block-puzzle"
        outcome={outcome}
        delta={delta}
        entry={m.entry}
        cancelled={refundSig.length > 0}
        momentKey={m.id.toString()}
        matchId={m.id.toString()}
        playAgainHref={`/play/queue?entry=${m.entry}`}
        opponent={m.opponent}
        isPrivate={m.challenge}
        txp={m.settled?.txp}
      >
        {why && <p className="note">{why}</p>}
        {view.error && <p className="status err" role="alert">{view.error}</p>}
      </MatchResult>
    );
  }
  if (!m) return <MatchStageLoading game="block-puzzle" me={me} />;

  const refund = async () => {
    setBusy("refund");
    setRefundError(null);
    try {
      const sig = await refundMatch(wallet, m.id, auth.getAccessToken);
      setRefundSig((s) => [...s, { label: "refund", sig, layer: "base" }]);
    } catch (e) {
      setRefundError(plainError(e));
    } finally {
      setBusy(null);
    }
  };

  const link = typeof window === "undefined" ? "" : `${window.location.origin}/play/challenge/${m.id.toString()}`;
  const checkInLeft = table && clock ? Math.max(0, Math.ceil(CHECKIN_SECS - (slot - table.assignedSlot) / 100)) : null;
  const readyIn = table && clock ? getReadySecs(table, clock, perf) : null;

  let kind: StageKind;
  let words: { kicker?: string; title?: string; line?: string } | undefined;
  let step: string | undefined;
  if (stage === "cancelling" || (stage === "waiting" && (busy === "refund" || refundSig.length > 0))) {
    // Nobody joined and the refund is on its way (or being sent): never the table or opponent screens.
    kind = "setup";
    step = CANCELLING_NOTE;
  } else if (stage === "waiting") {
    kind = "waiting";
  } else if (stage === "table") {
    kind = "setup";
    words = { kicker: "Block Burst · opponent found", title: "Waiting for a table", line: needTableLine(m.deadline, nowSecs * 1000) };
  } else if (stage === "setup" && view.note === UNBEGUN_NOTE) {
    kind = "setup";
    words = { kicker: "Block Burst · opponent found", title: "The Match never started", line: unbegunLine(m.deadline, nowSecs * 1000) };
  } else if (stage === "getReady") {
    kind = "setup";
    words = { title: readyIn === null ? "Get ready" : `Starting in ${readyIn}`, line: "Same pieces for you both, at the same time. Your 90 seconds start on zero." };
  } else if (view.elsewhere) {
    kind = "awaiting";
    words = { title: "Playing in another tab", line: ELSEWHERE_LINE };
  } else if (stage === "closing") {
    kind = "closing";
  } else {
    kind = "setup";
    const t = table;
    if (t && t.seatsOpen && !t.checkedIn[seat ?? 0] && t.phase === 1) step = "Checking you in";
    words = {
      title: t && t.phase === 2 ? "Dealing your pieces" : "Get ready",
      line:
        t && t.phase === 1 && t.checkedIn[seat ?? 0] && checkInLeft !== null
          ? `You’re in. Waiting for your opponent to check in (${checkInLeft} s). If they don’t, you win.`
          : "Your pieces are drawn in secret.",
    };
  }

  return (
    <MatchStage
      game="block-puzzle"
      matchId={matchId}
      kind={kind}
      entry={m.entry}
      win={winOf(m.entry, m.challenge)}
      me={me}
      opponent={m.opponent}
      step={step}
      deadline={kind === "waiting" ? m.deadline || undefined : undefined}
      challengeLink={m.challenge && kind === "waiting" ? link : null}
      opponentAbsent={kind === "closing" && !!table && table.reason === REASON.absent && !table.checkedIn[1 - (seat ?? 0)]}
      commit={view.commit}
      delayed={delayedOf(m, nowSecs)}
      error={refundError ?? view.error}
      words={words}
      actions={
        <>
          {kind === "waiting" && (
            <StageAction disabled={busy !== null || refundSig.length > 0} onClick={() => void refund()}>
              {busy === "refund" || refundSig.length > 0 ? "Refunding…" : "Cancel and refund"}
            </StageAction>
          )}
          {view.refundable && kind !== "waiting" && (
            <StageAction disabled={busy !== null} onClick={() => void refund()}>
              Refund Match
            </StageAction>
          )}
        </>
      }
    />
  );
}
