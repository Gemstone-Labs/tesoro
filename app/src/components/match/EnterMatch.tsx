"use client";

import { useEffect, useRef, useState } from "react";
import { GetGemasButton } from "@/components/deposit/GetGemasButton";
import { useRouter } from "next/navigation";
import { Busy, Button, GemaAmount } from "@/components/ui";
import { PlayerAvatar, usePlayerLabel } from "@/components/account/Player";
import { FriendPicker } from "@/components/friends/FriendPicker";
import { useFriends } from "@/lib/friends/FriendsProvider";
import { FriendsError } from "@/lib/friends/client";
import { useQueue } from "@/components/lobby/useQueue";
import { useAccount } from "@/lib/account";
import { PRIVATE_WIN_LINE, winLine } from "@/lib/tournament/win";
import { challengeOffer, type ChallengeOffer } from "@/lib/chain/challenge-offer";
import { fetchMatch } from "@/lib/chain/read";
import { entryError, errorNameOf } from "@/lib/chain/entry-errors";
import { chainShortfall, checkGemas } from "@/lib/chain/fresh-gemas";
import { seatsAt } from "@/lib/chain/lobby-plays";
import { ChallengeError, QueueUnconfirmedError, createChallenge, enterQueue, enterQuickPlay, joinChallenge, type Entered } from "@/lib/chain/match-flow";
import { DemoError } from "@/lib/chain/demo-client";
import { ageCall } from "@/lib/chain/age-client";
import { ageGate, readAgeCache, writeAgeCache } from "@/lib/age-gate";
import { AgeConfirm } from "./AgeConfirm";
import { rememberEntered } from "@/lib/chain/entered-hint";
import { fmtGemas } from "@/lib/format";
import { PRACTICE_FREE, practiceHref } from "@/lib/game-params";
import { GAME_NAMES } from "@/lib/mock";
import type { GameId } from "@/lib/mock";
import { plainError } from "@/lib/errors";
import "./enter.css";
import { BRAND } from "@/lib/brand";

export type EnterKind =
  | { kind: "queue"; entry: number; game?: GameId; /** Quick play: search these Games, in this order, instead of one. */ games?: GameId[] }
  | { kind: "challenge-new"; entry: number; game?: GameId; /** A Rematch: the opponent of the Match being replayed. */ opponent?: string }
  | { kind: "challenge-join"; id: string };

/** What the Queue says once a seat is open: every Game starts when someone joins. */
const OPENED_LINE: Record<GameId, string> = {
  "block-puzzle": "Match opened. Stay on this page until someone joins.",
  holdem: "Entered the Queue.",
  "trading-duel": "Entered the Queue.",
  vanguard: "Entered the Queue.",
};

/** The Game this page enters. A Challenge link's is its Match's, so it is known only once the Challenge is read. */
export function enterGame(props: Exclude<EnterKind, { kind: "challenge-join" }>): GameId;
export function enterGame(props: EnterKind, offer: ChallengeOffer | "failed" | null): GameId | null;
export function enterGame(props: EnterKind, offer: ChallengeOffer | "failed" | null = null): GameId | null {
  if (props.kind !== "challenge-join") return props.game ?? "block-puzzle";
  return offer !== null && offer !== "failed" && offer.kind !== "gone" ? offer.game : null;
}

function explain(e: unknown): { text: string; short?: boolean } {
  // short: the Player is short of Gemas, so the screen offers Buy Gemas instead of Retry
  if (errorNameOf(e) === "NotEnoughGemas") return { text: entryError(e), short: true };
  if (e instanceof ChallengeError || e instanceof QueueUnconfirmedError) return { text: e.message };
  if (e instanceof DemoError || e instanceof FriendsError) return { text: e.message };
  return { text: entryError(e) };
}

/**
 * Sign-in gate -> Queue / Challenge -> the Match. For the Queue, opening this page is the confirmation (Play now
 * was the tap). A new Challenge waits for Open Challenge, so a Friend can be picked first. A Challenge link shows
 * the Challenge (its entry, who sent it) and waits for Accept Challenge: a link alone never spends Gemas.
 * It runs once per visit.
 */
export function EnterMatch(props: EnterKind) {
  const { auth, snapshot, onChain, loading, gemas, refresh } = useAccount();
  const router = useRouter();
  const started = useRef(false);
  const attempted = useRef(false);
  const [status, setStatus] = useState("Getting your wallet ready…");
  const [failure, setFailure] = useState<{ text: string; short?: boolean } | null>(null);
  const [launched, setLaunched] = useState(false);
  const [existing, setExisting] = useState<string | null>(null);
  const friends = useFriends();
  const [picked, setPicked] = useState<string | null>(props.kind === "challenge-new" ? (props.opponent ?? null) : null);
  const [picking, setPicking] = useState(false);
  const [confirmed, setConfirmed] = useState(props.kind === "queue");
  // A Challenge link: the Challenge, "failed" when the read failed, and the viewer it was read for (null: signed out).
  const [read, setRead] = useState<OfferRead | null>(null);
  const pickedName = usePlayerLabel(picked);
  const pickedFriend = picked !== null && friends.relation(picked) === "friend";
  /**
   * Shows the new Challenge to the picked Player if they are a Friend (the server checks; their Friends page, an
   * email if they opted in). The server reads the new Match from its own RPC, which can lag a moment behind:
   * it retries a few times. The link works either way.
   */
  const tellFriend = async (id: string) => {
    if (!picked) return;
    for (let i = 0; i < 4; i++) {
      try {
        await friends.act("challenge", { matchId: id.toString(), to: picked });
        return;
      } catch (e) {
        if (!(e instanceof FriendsError && e.code === "not-your-challenge")) return;
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  };
  /** A Challenge for a Friend counts toward the opener's daily cap: refused before any Gemas go in, not after. */
  const checkRoom = async () => {
    if (!pickedFriend) return;
    await friends.act("challenge-check").catch((e) => {
      if (e instanceof FriendsError && e.code === "challenge-cap") throw e;
    });
  };
  const [freshRead, setFreshRead] = useState<"ok" | "failed" | null>(null);
  const [ageServer, setAgeServer] = useState<boolean | null>(null);
  const [ageChecked, setAgeChecked] = useState(false);
  const [ageBusy, setAgeBusy] = useState(false);
  const [ageError, setAgeError] = useState<string | null>(null);
  const seats = useQueue();
  const signer = auth.signer;
  const signedOut = auth.status === "signed-out";
  const me = snapshot?.accountKey ?? null;
  const viewer = signedOut ? null : me?.toBase58();
  const offer = offerFor(read, viewer);
  const game = enterGame(props, offer);
  const key = props.kind === "challenge-join" ? props.id : String(props.entry);
  // Own Gemas cover a new entry or Challenge; a joined Challenge is checked on chain.
  // Only before the entry starts: it takes the Gemas and would trip this check itself.
  const gemasCheck = !launched && props.kind !== "challenge-join" && onChain && !loading ? checkGemas(gemas.available, props.entry, freshRead === "ok") : "enough";
  // A shortfall is only believed after a fresh read: Gemas from a recent purchase may not be in the cached list yet.
  // When that read fails nothing is confirmed, so the entry goes ahead and the chain has the last word.
  const entryGemas = props.kind === "challenge-join" ? 0 : props.entry;
  // The chain refused for lack of Gemas while the balance shown covers the entry: the new Gemas are still landing.
  const landing = failure?.short === true && props.kind !== "challenge-join" && chainShortfall(gemas.available, entryGemas) === "landing";
  const needsGemas = props.kind !== "challenge-join" && (gemasCheck === "short" || (failure?.short === true && !landing));
  const rechecking = gemasCheck === "recheck" && freshRead !== "failed";

  useEffect(() => {
    if (!rechecking) return;
    let stopped = false;
    void refresh().then(
      (ok) => !stopped && setFreshRead(ok ? "ok" : "failed"),
      () => !stopped && setFreshRead("failed"),
    );
    return () => {
      stopped = true;
    };
  }, [rechecking, refresh]);

  const challengeId = props.kind === "challenge-join" ? props.id : null;
  // Signed out, the Challenge is read as anyone can read it; signing in reads it again, now checking who it was sent to.
  useEffect(() => {
    if (challengeId === null || viewer === undefined) return;
    let stopped = false;
    void fetchMatch(challengeId, viewer === null ? null : me).then(
      (m) => {
        if (stopped) return;
        const o = challengeOffer(m);
        setRead({ viewer, offer: o });
        // Already in this Match: nothing to accept, the join step just goes on to it.
        if (o.kind === "yours") setConfirmed(true);
      },
      () => !stopped && setRead({ viewer, offer: "failed" }),
    );
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challengeId, viewer]);
  const offered = offer !== null && offer !== "failed" && offer.kind === "offer" ? offer : null;
  const openerName = usePlayerLabel(offered?.opener ?? null);

  const authorityKey = signer?.publicKey.toBase58() ?? null;
  // Only read once a signer exists, which is after hydration.
  const ageCached = authorityKey ? readAgeCache(authorityKey) : false;
  const gate = signer ? ageGate({ server: ageServer, cached: ageCached, checked: ageChecked }) : "checking";

  useEffect(() => {
    if (!signer || !authorityKey) return;
    if (readAgeCache(authorityKey)) return;
    let stopped = false;
    void ageCall("status", signer, auth.getAccessToken).then(
      (ok) => !stopped && (setAgeServer(ok), setAgeChecked(true)),
      () => !stopped && setAgeChecked(true),
    );
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorityKey]);

  async function confirmAge() {
    if (!signer || !authorityKey) return;
    setAgeBusy(true);
    setAgeError(null);
    try {
      await ageCall("confirm", signer, auth.getAccessToken);
      writeAgeCache(authorityKey);
      setAgeServer(true);
    } catch (e) {
      setAgeError(plainError(e));
    } finally {
      setAgeBusy(false);
    }
  }

  useEffect(() => {
    // A failed attempt is retried by reloading the page, never by this effect re-running.
    if (!signer || !confirmed || started.current || attempted.current || loading || needsGemas || rechecking || gate !== "go") return;
    started.current = true;
    attempted.current = true;
    setLaunched(true);
    void (async () => {
      try {
        setStatus("Checking your Account…");
        const entered = (r: Entered, inGame: GameId) => {
          if (r.via === "existing") return setExisting(r.id);
          setStatus(r.via === "joined" ? "Opponent found." : OPENED_LINE[inGame]);
          if (r.via === "opened") rememberEntered(r.id, { game: inGame, entry: entryGemas, challenge: false });
          router.replace(`/play/match/${r.id}`);
        };
        if (props.kind === "queue") {
          if (props.games) {
            const r = await enterQuickPlay(signer, props.entry, auth.getAccessToken, props.games, setStatus);
            entered(r, r.game);
          } else {
            const r = await enterQueue(signer, props.entry, auth.getAccessToken, props.game, setStatus);
            entered(r, enterGame(props));
          }
        } else if (props.kind === "challenge-new") {
          await checkRoom();
          const id = await createChallenge(signer, props.entry, auth.getAccessToken, props.game, setStatus, picked);
          await tellFriend(id);
          rememberEntered(id, { game: enterGame(props), entry: props.entry, challenge: true });
          router.replace(`/play/match/${id}`);
        } else {
          setStatus("Joining the Challenge…");
          await joinChallenge(signer, props.id, auth.getAccessToken);
          router.replace(`/play/match/${props.id}`);
        }
      } catch (e) {
        started.current = false;
        setFailure(explain(e));
      }
    })();
    // The mode and entry are fixed for this page instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signer, key, loading, needsGemas, rechecking, gate, confirmed]);

  const quickGames = props.kind === "queue" ? props.games : undefined;
  const invited = signedOut && offered !== null;
  const title = invited ? `${openerName} challenged you` : quickGames ? "Quick play" : props.kind === "queue" ? "Play now" : props.kind === "challenge-new" ? "New Challenge" : "Challenge";
  const meKey = me?.toBase58() ?? null;
  // Players waiting at this entry you can be paired with (the opponent seat cycles through them while the Queue runs).
  // A Player you back never is: tesoro_core refuses that join.
  const waiting =
    props.kind === "queue" && seats
      ? (quickGames ?? (game ? [game] : [])).flatMap((g) => seatsAt(seats[g], props.entry, meKey ?? undefined).open)
      : [];
  const found = status === "Opponent found.";
  const busy = !signedOut && existing === null && !needsGemas && !failure && gate !== "ask";
  const seat = found ? "Opponent" : props.kind === "challenge-new" ? (picked ? pickedName : null) : props.kind === "challenge-join" ? (offered ? openerName : "Opponent") : waiting.length ? `${waiting.length} waiting` : "Open seat";
  // Under Open Challenge, before the Match exists: what happens to the Friend picked.
  const waitLine = pickedFriend
    ? `${pickedName} sees it on their Friends page. You also get a link to send them. Only ${pickedName} can accept it.`
    : picked
      ? `Send ${pickedName} your link once the Match opens. Only ${pickedName} can accept it.`
      : "Your link is ready once the Match opens. Whoever accepts it first joins.";
  return (
    <section className="enter" aria-label={title}>
      <header className="enter-head">
        <span className="enter-kicker">
          {quickGames ? quickGames.map((g) => GAME_NAMES[g]).join(" · ") : game && GAME_NAMES[game]}
          {!quickGames && game === "trading-duel" ? " · SOL" : ""}
        </span>
        <h1 className={`enter-title${invited ? " invited" : ""}`}>{found ? "Opponent found" : title}</h1>
      </header>
      <div className="enter-arena">
        <figure className="enter-seat">
          <span className="cut enter-av">{meKey ? <PlayerAvatar account={meKey} size={112} /> : <span className="enter-q">?</span>}</span>
          <figcaption>You</figcaption>
        </figure>
        <div className="enter-pot">
          {props.kind !== "challenge-join" ? (
            <div className="cut cut-card enter-plaque">
              <span className="enter-label">Your entry</span>
              <GemaAmount value={props.entry} size="lg" usd />
              <small>{winLine(props.entry, props.kind === "challenge-new")}</small>
            </div>
          ) : offered ? (
            <div className="cut cut-card enter-plaque">
              <span className="enter-label">Your entry</span>
              <GemaAmount value={offered.entry} size="lg" usd />
              <small>{PRIVATE_WIN_LINE}</small>
            </div>
          ) : (
            <span className="enter-vs">VS</span>
          )}
        </div>
        <figure className={`enter-seat${busy && confirmed && !found ? " seeking" : ""}`}>
          <span className="cut enter-av">
            {props.kind === "challenge-new" && picked ? (
              <PlayerAvatar account={picked} size={112} />
            ) : offered ? (
              <PlayerAvatar account={offered.opener} size={112} />
            ) : (
              <SeekingFace keys={found ? [] : waiting} />
            )}
          </span>
          {seat && <figcaption>{seat}</figcaption>}
          {props.kind === "challenge-new" && !confirmed && !signedOut && (
            <Button size="sm" onClick={() => setPicking(true)}>
              {picked ? "Change" : "Select friend"}
            </Button>
          )}
        </figure>
      </div>
      <div className="enter-foot">
        {signedOut && props.kind !== "challenge-join" ? (
          <>
            <p className="meta">Sign in to play a Match.</p>
            <Button block onClick={() => auth.openSignIn("Enter a Match")}>Sign in</Button>
            {props.kind === "queue" && game && <Button block href={practiceHref(game)}>{PRACTICE_FREE}</Button>}
          </>
        ) : gate === "ask" ? (
          <AgeConfirm busy={ageBusy} error={ageError} onConfirm={() => void confirmAge()} onDecline={() => router.replace("/play")} />
        ) : existing !== null && game ? (
          <>
            <p className="status" role="status">You still have a {GAME_NAMES[game]} Match to play. Finish it before entering another.</p>
            <div className="hstack wrap">
              <Button variant="money" href={`/play/match/${existing}`}>Continue</Button>
              <Button href="/play">Back to games</Button>
            </div>
          </>
        ) : needsGemas && game ? (
          <>
            <p className="status err" role="status">You need {fmtGemas(entryGemas)} Gemas to enter. You have {fmtGemas(gemas.available)}.</p>
            <div className="hstack wrap">
              <GetGemasButton intent={{ game, need: entryGemas }} />
              <Button href={practiceHref(game)}>Practice free</Button>
              <Button href="/play">Back to games</Button>
            </div>
          </>
        ) : failure ? (
          <>
            <p className="status err" role="alert">{landing ? "Your new Gemas are still landing. Try again in a few seconds." : failure.text}</p>
            <div className="hstack wrap">
              {failure.short && !landing ? <GetGemasButton intent={game ? { game } : undefined} /> : <Button onClick={() => window.location.reload()}>Retry</Button>}
              <Button href="/play">Back to games</Button>
            </div>
          </>
        ) : (!confirmed || signedOut) && props.kind === "challenge-join" ? (
          offer === null ? (
            <Busy>Reading the Challenge…</Busy>
          ) : offer === "failed" ? (
            <>
              <p className="status err" role="alert">Could not read this Challenge. Check your connection and try again.</p>
              <div className="hstack wrap">
                <Button onClick={() => window.location.reload()}>Retry</Button>
                <Button href="/play">Back to games</Button>
              </div>
            </>
          ) : offer.kind === "gone" ? (
            <>
              <p className="status err" role="alert">{offer.text}</p>
              {signedOut && offer.problem === "taken" && (
                <>
                  <p className="meta">If it was you, sign in to go on to the Match.</p>
                  <Button block onClick={() => auth.openSignIn("go on to your Match")}>Sign in</Button>
                </>
              )}
              <Button href="/play">Back to games</Button>
            </>
          ) : offered && signedOut ? (
            <ChallengeInvite offer={offered} onSignIn={() => auth.openSignIn("accept this Challenge")} />
          ) : offered ? (
            <ChallengeAccept opener={openerName} offer={offered} onAccept={() => setConfirmed(true)} />
          ) : null
        ) : !confirmed ? (
          <>
            <Button variant="money" block onClick={() => setConfirmed(true)}>
              {picked ? `Open Challenge for ${pickedName}` : "Open Challenge"}
            </Button>
            <p className="meta">{waitLine}</p>
          </>
        ) : (
          <>
            <Busy>{status}</Busy>
          </>
        )}
        {onChain && snapshot && !snapshot.exists && <p className="note">First time: we create your {BRAND.name} Account as part of this step.</p>}
      </div>
      {props.kind === "challenge-new" && (
        <FriendPicker
          open={picking}
          picked={picked}
          onClose={() => setPicking(false)}
          onPick={(p) => setPicked(p)}
          onOpen={() => {
            setPicking(false);
            setConfirmed(true);
          }}
        />
      )}
    </section>
  );
}

type OpenOffer = Extract<ChallengeOffer, { kind: "offer" }>;
export interface OfferRead {
  viewer: string | null;
  offer: ChallengeOffer | "failed";
}

/**
 * The Challenge as read for the current viewer (null: signed out, undefined: not known yet). A read made for someone else
 * is no answer: one made signed out never checked who the Challenge was sent to.
 */
export function offerFor(read: OfferRead | null, viewer: string | null | undefined): ChallengeOffer | "failed" | null {
  return read !== null && read.viewer === viewer ? read.offer : null;
}

/**
 * A Challenge link opened signed out: only what anyone can read on chain, then signing in or free Practice. Whether the
 * visitor is the Player it was sent to is checked once they sign in.
 */
export function ChallengeInvite({ offer, onSignIn }: { offer: OpenOffer; onSignIn: () => void }) {
  const name = GAME_NAMES[offer.game];
  return (
    <>
      <p className="enter-terms">
        {name} · {fmtGemas(offer.entry)} {offer.entry === 1 ? "Gema" : "Gemas"} each · winner takes both
      </p>
      <Button variant="light" block onClick={onSignIn}>
        Sign in to accept
      </Button>
      <Button block href={practiceHref(offer.game)}>
        Practice {name} free
      </Button>
    </>
  );
}

/** What a Challenge link asks before any Gemas are spent: who sent it, in which Game, for what entry. */
export function ChallengeAccept({ opener, offer, onAccept }: { opener: string; offer: OpenOffer; onAccept: () => void }) {
  return (
    <>
      <p className="meta">
        {opener} challenged you to {GAME_NAMES[offer.game]}. You both put in {fmtGemas(offer.entry)} {offer.entry === 1 ? "Gema" : "Gemas"}.
      </p>
      <div className="hstack wrap">
        <Button variant="money" onClick={onAccept}>
          Accept Challenge
        </Button>
        <Button href="/play">Not now</Button>
      </div>
    </>
  );
}

/** The empty seat: flicks through the faces waiting in the Queue, or a question mark when there are none. */
function SeekingFace({ keys }: { keys: string[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (keys.length < 2) return;
    const t = setInterval(() => setI((n) => n + 1), 900);
    return () => clearInterval(t);
  }, [keys.length]);
  if (!keys.length) return <span className="enter-q">?</span>;
  const k = keys[i % keys.length];
  return <PlayerAvatar key={k} account={k} size={112} />;
}
