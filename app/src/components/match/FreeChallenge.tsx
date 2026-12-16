"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePlayerLabel } from "@/components/account/Player";
import { Busy, Button, Card } from "@/components/ui";
import { BlockPuzzleGame } from "@/games/block-puzzle/BlockPuzzleGame";
import { replay, type Move } from "@/games/block-puzzle/engine";
import { replayBoard } from "@/games/block-puzzle/burst-board";
import { useAccount } from "@/lib/account";
import { plainError } from "@/lib/errors";
import { fmtWhen } from "@/lib/format";
import { friendsCall } from "@/lib/friends/client";
import { FREE_RUN_SECONDS, freeOutcome, pageDeadline, type FreeChallengeView, type FreeRun } from "@/lib/friends/free";
import { useFriends } from "@/lib/friends/FriendsProvider";

const FREE_LINE = "Free: no Gemas, no TXP, no prize chances.";
const RUN_WORDS: Record<FreeRun, string> = { ready: "hasn’t played yet", playing: "playing now", done: "has played", unplayed: "didn’t play" };
type Action = "free-accept" | "free-cancel" | "free-start";

/**
 * A Free Challenge's page (`/play/challenge/free-<id>`): accept or cancel it, play your own run when you like within a
 * day of acceptance, wait for the other Player's run, and read the result.
 */
export function FreeChallenge({ id }: { id: string }) {
  const { me, status, unlock } = useFriends();
  const { auth } = useAccount();
  if (status === "signed-out")
    return (
      <Card large as="section" aria-label="Free Challenge">
        <div className="stack">
          <h1 className="page-title">Free Challenge</h1>
          <p className="meta">{FREE_LINE}</p>
          <Button block onClick={() => auth.openSignIn("play a Free Challenge")}>Sign in</Button>
        </div>
      </Card>
    );
  if (status !== "ready" || !me)
    return status === "error" ? <Button onClick={() => void unlock()}>Try again</Button> : <Busy>Loading the Challenge…</Busy>;
  return <FreeGame key={me} me={me} id={id} />;
}

function FreeGame({ id, me }: { id: string; me: string }) {
  const { auth: { getAccessToken } } = useAccount();
  const [match, setMatch] = useState<FreeChallengeView>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The log the board resumes from: set when the page loads or the server's log differs from this page's.
  const [base, setBase] = useState<{ moves: Move[]; revision: number }>({ moves: [], revision: 0 });
  // When this Player's run ends, on this page's clock.
  const [deadline, setDeadline] = useState(0);
  // Moves this page placed that the server refused because they reached it after the run ended.
  const [late, setLate] = useState(0);
  const moves = useRef<Move[]>([]);
  const saved = useRef(0);
  const pending = useRef(false);
  const queued = useRef<Action | "flush" | null>(null);

  // One request at a time. Moves placed while a save is out go with the next one (the full log, so a lost answer is harmless).
  const sync = useCallback(
    async function send(action?: Action) {
      if (pending.current) {
        if (action) queued.current = action;
        else if (moves.current.length > saved.current) queued.current ??= "flush";
        return;
      }
      pending.current = true;
      try {
        const op = action ?? (moves.current.length > saved.current ? "free-play" : "free-read");
        const sentAt = performance.now();
        const next = (await friendsCall(op, { id, moves: op === "free-play" ? moves.current.slice() : undefined }, getAccessToken)) as FreeChallengeView;
        if (next.ends) setDeadline((d) => d || pageDeadline(sentAt, next));
        // The server's log wins: after a reload, or when another tab played, the board restarts from it.
        const local = moves.current;
        if (next.moves.length > local.length || next.moves.some((m, i) => m.piece !== local[i].piece || m.x !== local[i].x || m.y !== local[i].y)) {
          moves.current = next.moves.slice();
          setBase((b) => ({ moves: next.moves.slice(), revision: b.revision + 1 }));
        }
        saved.current = next.moves.length;
        if (next.myRun === "done" && moves.current.length > next.moves.length) {
          setLate(moves.current.length - next.moves.length);
          moves.current = next.moves.slice();
        }
        setMatch(next);
        setError("");
      } catch (e) {
        setError(plainError(e));
      } finally {
        pending.current = false;
        if (action) setBusy(false);
        const follow = queued.current;
        queued.current = null;
        if (follow) void send(follow === "flush" ? undefined : follow);
      }
    },
    [getAccessToken, id],
  );

  const act = (action: Action) => {
    setBusy(true);
    void sync(action);
  };

  const phase = match?.phase;
  const myRun = match?.myRun;
  // Every second while this Player's clock runs; otherwise just often enough to see the other Player's run land.
  useEffect(() => {
    if (phase && phase !== "waiting" && phase !== "playing") return;
    void sync();
    const timer = setInterval(() => void sync(), myRun === "playing" ? 1000 : 5000);
    return () => clearInterval(timer);
  }, [sync, phase, myRun]);

  const side = match ? freeOutcome(match, me) : null;
  const otherName = usePlayerLabel(side?.other);

  if (match && side && match.myRun === "playing") {
    const seed = BigInt(match.seed);
    const resumed = replay(seed, base.moves);
    if (resumed.ok && !resumed.state.over && deadline)
      return (
        <BlockPuzzleGame
          key={base.revision}
          run={{
            seed,
            resume: base.moves.length ? replayBoard(seed, base.moves) : undefined,
            entry: 0,
            win: { kind: "free" },
            remainingMs: () => deadline - performance.now(),
            onMove: (move) => {
              moves.current.push(move);
              void sync();
            },
            onEnd: () => void sync(),
          }}
          overNote="Saving your score…"
          matchPanel={<div className="bpx-status">{error || `${otherName} · ${RUN_WORDS[match.theirRun]}`}</div>}
        />
      );
  }

  return (
    <Card large as="section" aria-label="Free Challenge">
      <div className="stack-lg">
        <h1 className="page-title">Free Challenge · Block Burst</h1>
        {side && <p>You vs {otherName}</p>}
        <p className="meta">{FREE_LINE}</p>
        {!match && !error && <Busy>Loading the Challenge…</Busy>}
        {match && side && phase === "waiting" && (
          match.opener === me ? (
            <>
              <Busy>Waiting for {otherName} to accept.</Busy>
              <p className="meta">If {otherName} doesn’t accept within 24 hours, the Challenge ends. Once accepted, you each play your {FREE_RUN_SECONDS} seconds when you like.</p>
              <Button disabled={busy} onClick={() => act("free-cancel")}>Cancel Challenge</Button>
            </>
          ) : (
            <>
              <p>{otherName} challenged you. After you accept, you each play your {FREE_RUN_SECONDS} seconds when you like, within a day.</p>
              <Button variant="money" block disabled={busy} onClick={() => act("free-accept")}>Accept Free Challenge</Button>
            </>
          )
        )}
        {match && side && phase === "playing" && match.myRun === "ready" && (
          <>
            <p>
              Your {FREE_RUN_SECONDS} seconds start when you tap Play. Play by <b>{fmtWhen(match.playBy)}</b>.
            </p>
            <p className="meta">
              {otherName}: {RUN_WORDS[match.theirRun]}. Scores show once you have both played.
            </p>
            <Button variant="money" block disabled={busy} onClick={() => act("free-start")}>Play</Button>
          </>
        )}
        {match && side && phase === "playing" && match.myRun !== "ready" && (
          <>
            <p>
              Your score: <b className="tnum">{side.mine ?? 0}</b>
            </p>
            <Busy>
              {match.theirRun === "playing" ? `${otherName} is playing now…` : `Waiting for ${otherName} to play, by ${fmtWhen(match.playBy)}.`}
            </Busy>
            <p className="meta">The result shows once you have both played.</p>
          </>
        )}
        {side?.headline && (
          <>
            <h2>{side.headline}</h2>
            <p className="tnum">
              You {side.mine ?? "didn’t play"} · {otherName} {side.theirs ?? "didn’t play"}
            </p>
            {phase === "not-played" && <p className="meta">A Free Challenge needs both Players to play within a day of accepting.</p>}
          </>
        )}
        {late > 0 && side && (
          <p className="meta">
            Your last {late === 1 ? "move" : `${late} moves`} reached us after your {FREE_RUN_SECONDS} seconds ended, so your saved score is {side.mine ?? 0}.
          </p>
        )}
        {phase === "cancelled" && <p>This Challenge was cancelled.</p>}
        {phase === "expired" && <p>This Challenge ran out before it was accepted.</p>}
        {error && <p className="status err" role="alert">{error}</p>}
        <Button href="/friends">Back to Friends</Button>
      </div>
    </Card>
  );
}
