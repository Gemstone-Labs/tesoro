"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePlayerLabel } from "@/components/account/Player";
import { Busy, Button, Card } from "@/components/ui";
import { BlockPuzzleGame } from "@/games/block-puzzle/BlockPuzzleGame";
import { replay, type Move } from "@/games/block-puzzle/engine";
import { useAccount } from "@/lib/account";
import { friendsCall } from "@/lib/friends/client";
import { freeOutcome, type FreeMatch } from "@/lib/friends/free";
import { useFriends } from "@/lib/friends/FriendsProvider";

const FREE_LINE = "Free: no Gemas, no TXP, no prize chances.";
type Action = "free-accept" | "free-cancel";

/** A Free Challenge's page (`/play/challenge/free-<id>`): accept or cancel it, play it, and read its result. */
export function FreeChallenge({ id }: { id: string }) {
  const { me, status, unlock } = useFriends();
  const { auth } = useAccount();
  if (status === "signed-out")
    return (
      <Card large as="section" aria-label="Free Challenge">
        <div className="stack">
          <h1 className="page-title">Free Challenge</h1>
          <p className="meta">{FREE_LINE}</p>
          <Button block onClick={() => auth.openSignIn("play a free Challenge")}>Sign in</Button>
        </div>
      </Card>
    );
  if (status !== "ready" || !me)
    return status === "error" ? <Button onClick={() => void unlock()}>Try again</Button> : <Busy>Loading the Challenge…</Busy>;
  return <FreeGame key={me} me={me} id={id} />;
}

function FreeGame({ id, me }: { id: string; me: string }) {
  const { auth: { getAccessToken } } = useAccount();
  const [match, setMatch] = useState<FreeMatch>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The log the board resumes from: set when the page loads or the server's log differs from this page's.
  const [base, setBase] = useState<{ moves: Move[]; revision: number }>({ moves: [], revision: 0 });
  // When the 90 seconds end, on this page's clock.
  const [deadline, setDeadline] = useState(0);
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
        const next = (await friendsCall(op, { id, moves: op === "free-play" ? moves.current.slice() : undefined }, getAccessToken)) as FreeMatch;
        if (next.ends) setDeadline((d) => d || performance.now() + next.ends - next.now);
        // The server's log wins: after a reload, or when another tab played, the board restarts from it.
        const local = moves.current;
        if (next.moves.length > local.length || next.moves.some((m, i) => m.piece !== local[i].piece || m.x !== local[i].x || m.y !== local[i].y)) {
          moves.current = next.moves.slice();
          setBase((b) => ({ moves: next.moves.slice(), revision: b.revision + 1 }));
        }
        saved.current = next.moves.length;
        setMatch(next);
        setError("");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Reconnecting…");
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
  useEffect(() => {
    if (phase && phase !== "waiting" && phase !== "playing") return;
    void sync();
    const timer = setInterval(() => void sync(), 1000);
    return () => clearInterval(timer);
  }, [sync, phase]);

  const side = match ? freeOutcome(match, me) : null;
  const otherName = usePlayerLabel(side?.other);

  if (match && side && phase === "playing") {
    const seed = BigInt(match.seed);
    const resumed = replay(seed, base.moves);
    if (resumed.ok && !resumed.state.over && deadline)
      return (
        <BlockPuzzleGame
          key={base.revision}
          run={{
            seed,
            resume: base.moves.length ? resumed.state : undefined,
            entry: 0,
            win: { kind: "free" },
            remainingMs: () => deadline - performance.now(),
            onMove: (move) => {
              moves.current.push(move);
              void sync();
            },
            onEnd: () => void sync(),
          }}
          overNote={`Waiting for ${otherName}…`}
          matchPanel={<div className="bpx-status">{error || `${otherName} · ${side.theirs}`}</div>}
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
              <Busy>Waiting for {otherName} to accept. Stay on this page: your 90 seconds start together.</Busy>
              <p className="meta">The invitation ends after 24 hours.</p>
              <Button disabled={busy} onClick={() => act("free-cancel")}>Cancel Challenge</Button>
            </>
          ) : (
            <>
              <p>{otherName} challenged you. Your 90 seconds start when you accept.</p>
              <Button variant="money" block disabled={busy} onClick={() => act("free-accept")}>Accept free Challenge</Button>
            </>
          )
        )}
        {phase === "playing" && <Busy>Your run is over. Waiting for {otherName}…</Busy>}
        {side?.headline && (
          <>
            <h2>{side.headline}</h2>
            <p className="tnum">
              You {side.mine} · {otherName} {side.theirs}
            </p>
          </>
        )}
        {phase === "cancelled" && <p>This Challenge was cancelled.</p>}
        {phase === "expired" && <p>This Challenge ran out before it was accepted.</p>}
        {error && <p className="status err" role="alert">{error}</p>}
        <Button href="/friends">Back to Friends</Button>
      </div>
    </Card>
  );
}
