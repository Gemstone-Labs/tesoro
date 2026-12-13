"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { BookOpen, ChevronLeft, CircleMinus, Dumbbell, Hexagon, ScrollText, UserPlus, Vibrate, VibrateOff, X, Zap, type LucideIcon } from "lucide-react";
import { HowToPlayTab } from "@/components/how-to-play";
import { PlayerAvatar, PlayerName } from "@/components/account/Player";
import { Button, GemaAmount, GemaMark } from "@/components/ui";
import { refundByText } from "@/lib/chain/match-status";
import { fmtGemas } from "@/lib/format";
import { practiceHref } from "@/lib/game-params";
import { Arena, GameMenu, type GameMenuItem } from "../fx";
import type { BrakeStatus } from "./brake";
import { useCrashMoment } from "./crash";
import { RailcarStage } from "./RailcarStage";
import { NO_TELLS, type Tells } from "./tell-state";
import { railcarHaptics } from "./tells";
import type { RailcarView, ResultRow, Rider } from "./view";
import { PLACE_WORDS, clock } from "./words";
import "./railcar.css";

export { clock };
const g = (v: bigint) => Number(v);

/**
 * The Tells: the line icon (history), the picked image (`public/art/final/railcar/tell-*.webp`) the chips show, and whether
 * the ride has shown it. The Glow chip lights at the first glow heard, false or real: nothing on screen says which.
 */
export const TELLS: { name: string; Icon: LucideIcon; art: string; on: (t: Tells) => boolean }[] = [
  { name: "Glow", Icon: CircleMinus, art: "/art/final/railcar/bomb-tell-1.webp", on: (t) => t.screws > 0 },
  { name: "Hot seams", Icon: Hexagon, art: "/art/final/railcar/bomb-tell-2.webp", on: (t) => t.panel },
  { name: "White-hot", Icon: Zap, art: "/art/final/railcar/bomb-tell-3.webp", on: (t) => t.sparks },
];
/** The Tell nearest the bomb that has shown (-1 before any). */
export const latestTell = (t: Tells) => TELLS.reduce((last, tell, i) => (tell.on(t) ? i : last), -1);

export interface RailcarActions {
  onBoard?: () => void;
  /** The page's reads keep failing, so it cannot see the car: Board waits until a read works. */
  boardDisabled?: boolean;
  onStepOff?: () => void;
  onJump?: () => void;
  onPlayAgain?: () => void;
  onShare?: () => void;
  onAddFriend?: (account: string) => void;
  /** A signed-out Spectator's way in before boarding. */
  onSignIn?: () => void;
  /** Opens the How to play guide: the tab on the car while boarding, and the menu item (never while aboard a real ride). */
  onHowTo?: () => void;
}

/** Someone watching a car they are not in: whether they can board now, and how many have boarded the next car (null: none yet). */
export interface RailcarWatch {
  signedIn: boolean;
  nextSeated: number | null;
}

export interface RailcarBrake {
  /** Where my Brake is (`brakeState`); without it, ready while one is left. */
  status?: BrakeStatus;
  /** Brakes left this ride (1 or 0). */
  left: number;
  /** Ms left of the Player's own slow period (0 when none runs). */
  activeMs: number;
  onBrake?: () => void;
}

/** The guide opens anywhere but a real ride the Player is in (never during a Match); Practice can stop for it. */
export const guideOpens = (view: RailcarView, practice: boolean): boolean => practice || view.phase !== "ride" || !view.me;

const statusOf = (b: RailcarBrake): BrakeStatus => b.status ?? (b.activeMs > 0 ? "on" : b.left === 0 ? "used" : "ready");

/** The Brake button: one per ride, my own state only. */
function BrakeButton({ brake }: { brake: RailcarBrake }) {
  const status = statusOf(brake);
  const state = status === "ready" ? "5s" : status === "sign" ? "sign first" : status === "sending" ? "sending" : status === "on" ? `${Math.ceil(brake.activeMs / 1000)}s` : status === "used" ? "used" : "soon";
  return (
    <div className={`rc-brake ${status}`}>
      <Button size="lg" block onClick={brake.onBrake} disabled={status !== "ready" && status !== "sign"} title="Halves the car for 5 s. Only you see it.">
        Brake <small className={status === "on" ? "mono" : undefined}>{state}</small>
      </Button>
    </div>
  );
}

/**
 * The one Railcar screen. Boarding and the Ride share the stage, so when the car leaves the layout turns into the Ride in
 * place: no navigation, no loading, the car starts rolling right. The Result follows. `busy` names the step being sent.
 * `practice`: a Practice ride (the PRACTICE tag, and the Result says what a real entry would have earned).
 */
export function RailcarScreen(props: RailcarScreenProps) {
  const { view, crash } = useCrashMoment(props.view);
  return <RailcarBody {...props} view={view} crash={crash} />;
}

interface RailcarScreenProps {
  view: RailcarView;
  actions?: RailcarActions;
  busy?: string | null;
  error?: string | null;
  brake?: RailcarBrake | null;
  watch?: RailcarWatch | null;
  practice?: boolean;
  /** A Practice ride stopped while the guide is open: the car stands still. */
  paused?: boolean;
}

function RailcarBody({
  view,
  actions = {},
  busy = null,
  error = null,
  brake: brakeProp = null,
  watch = null,
  practice = false,
  paused = false,
  crash = false,
}: RailcarScreenProps & { crash?: boolean }) {
  // While the bomb goes off the ride is over: nothing left to press.
  const brake = crash ? null : brakeProp;
  if (view.phase === "result") return <RailcarResult view={view} actions={actions} watch={watch} practice={practice} />;
  const riding = view.phase === "ride";
  const aboard = riding ? view.aboard : view.riders;
  const meAboard = riding ? view.me?.aboard === true : view.mySeat !== null;
  const delayed = riding ? view.delayed : null;
  const seatedHere = riding && view.me !== null;
  // The window cover (never the browser's own full screen): a Player's ride covers from departure until the Result;
  // Boarding and watching stay in the shell. The ⋯ menu's Full screen and F toggle the same cover in every phase.
  return (
    <Arena game="railcar" autoFull={riding && view.me !== null}>
      <section className={`rc${riding ? " riding" : " boarding"}${practice ? " practice" : ""}`} aria-label="Railcar">
        <Header entry={view.entry} practice={practice} onHowTo={guideOpens(view, practice) ? actions.onHowTo : undefined} />
        {riding ? (
          <div className="rc-top" key="ride">
            {delayed ? (
              <div className="cut cut-card rc-count">
                <span className="rc-count-label">{delayedWords(delayed, seatedHere).title}</span>
              </div>
            ) : (
              <>
                {watch && (
                  <span className="cut cut-chip rc-live">
                    <i aria-hidden="true" />
                    Live
                  </span>
                )}
                <p className="rc-clock mono" role="timer" aria-label={`Ride time ${clock(view.clockMs)}`}>
                  {clock(view.clockMs)}
                </p>
              </>
            )}
            <ol className="rc-tells" aria-label="Warnings">
              {TELLS.map(({ name, art, on }, i) => (
                <li key={name} className={`cut cut-chip rc-tell${on(view.tells) ? " on" : ""}`} aria-current={latestTell(view.tells) === i ? "step" : undefined}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- small picked image, 2x file */}
                  <img src={art} alt="" width={34} height={34} draggable={false} />
                  {name}
                </li>
              ))}
            </ol>
          </div>
        ) : (
          <div className="rc-top" key="board">
            <div className="cut cut-card rc-count">
              {view.leavesInSec !== null ? (
                <>
                  <span className="rc-count-label">Leaves in</span>
                  <span className="rc-count-big mono" role="timer">
                    {clock(view.leavesInSec * 1000)}
                  </span>
                </>
              ) : (
                <>
                  <span className="rc-count-label">Waiting for {view.minSeats} Players</span>
                </>
              )}
            </div>
            <p className="cut cut-chip rc-aboard-n">
              <strong>{view.seated} aboard</strong> of {view.maxSeats} seats
              {view.mySeat !== null && (
                <>
                  <span aria-hidden="true"> · </span>
                  <b className="rc-seat">Your seat {view.mySeat}</b>
                </>
              )}
            </p>
          </div>
        )}
        <div className="rc-stage-wrap">
          {!riding && actions.onHowTo && <HowToPlayTab name="Railcar" className="rc-how" onClick={actions.onHowTo} />}
          <RailcarStage aboard={aboard} moving={riding && !crash && !paused && !delayed} slow={riding && meAboard && !!brake && brake.activeMs > 0} tells={riding ? view.tells : NO_TELLS} rideMs={riding ? view.clockMs : 0} crash={crash} />
          {riding && brake && meAboard && brake.activeMs > 0 && (
            <p className="cut cut-chip rc-brake-tag">
              Your Brake <b className="mono">{Math.ceil(brake.activeMs / 1000)}s</b> · only you see this
            </p>
          )}
        </div>
        {riding && <TxpPile txp={view.txp} pile={view.pile} />}
        {!riding && <PlaceTxp txp={view.txp} seats={Math.max(view.seated, view.minSeats)} />}
        <Riders riders={aboard} label={riding ? `Aboard ${aboard.length}` : null} />
        <div className="rc-acts">
          {delayed ? (
            <p className="cut cut-card rc-delayed">{delayedWords(delayed, seatedHere).line}</p>
          ) : riding && watch && !view.me ? (
            <NextRide watch={watch} actions={actions} busy={busy} />
          ) : riding ? (
            view.me?.aboard ? (
              <>
                <div className="rc-jump">
                  <Button variant="money" size="lg" block onClick={actions.onJump} disabled={!!busy || crash}>
                    {busy === "jump" ? "Jumping…" : "Jump"}{" "}
                    <small>last three off paid</small>
                  </Button>
                </div>
                {brake && <BrakeButton brake={brake} />}
                {brake && statusOf(brake) === "sign" && <p className="rc-brake-note">Sign once so your Brake stays secret on this device</p>}
              </>
            ) : view.me ? (
              <p className="cut cut-card rc-jumped">
                You jumped at <span className="mono">{clock(view.me.jumpMs)}</span> ·{" "}
                {view.me.after < PLACE_WORDS.length ? (
                  <b>{PLACE_WORDS[view.me.after]} so far</b>
                ) : (
                  <>
                    {view.me.after} jumped after you: no TXP
                  </>
                )}
              </p>
            ) : null
          ) : view.mySeat !== null ? (
            <>
              <div className="rc-act-stepoff">
                <Button size="lg" block onClick={actions.onStepOff} disabled={!!busy}>
                  {busy === "step-off" ? "Stepping off…" : "Step off"}{" "}
                  <small>
                    Your <GemaMark size={11} /> {fmtGemas(g(view.entry))} back
                  </small>
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="rc-act-main">
                <Button variant="money" size="lg" block onClick={actions.onBoard} disabled={!!busy || !actions.onBoard || !!actions.boardDisabled}>
                  {busy === "board" ? "Boarding…" : (
                    <>
                      Board · <GemaMark size={16} /> {fmtGemas(g(view.entry))}
                    </>
                  )}
                </Button>
              </div>
              <p className="rc-caption">{!actions.onBoard ? "Sign in to board" : "Until it leaves you can step off and get your entry back"}</p>
              <div className="rc-act-side">
                <Button size="lg" block href={practiceHref("railcar")} icon={<Dumbbell aria-hidden="true" />}>
                  Practice free
                </Button>
              </div>
            </>
          )}
        </div>
        {error && (
          <p className="rc-error" role="alert">
            {error}
          </p>
        )}
      </section>
    </Arena>
  );
}

/** Entries drawn on the pile; more show as "+N". */
const PILE_SHOWN = 8;

/**
 * What the three places earn, in TXP (50 per Gema aboard, split 60/25/15): shown with the entry before the car leaves, for the
 * size the car has now.
 */
export function PlaceTxp({ txp, seats }: { txp: bigint[]; seats: number }) {
  return (
    <div className="cut cut-card rc-prize rc-txp-card" role="group" aria-label={`Places earn ${txp.map((t) => `${t} TXP`).join(", ")} for ${seats} aboard`}>
      <p className="rc-prize-main">
        <span className="rc-prize-label">Last three off earn</span>
        <small>for {seats} aboard, more as it fills</small>
      </p>
      <ol className="rc-txp-places">
        {txp.map((t, i) => (
          <li key={i}>
            <span>{PLACE_WORDS[i]}</span> <b className="mono">{t.toString()} TXP</b>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The TXP the places earn and the pile of dropped entries. The TXP was fixed when the car left (50 per Gema aboard) and never
 * moves: a Jump drops that Player's entry onto the pile beside it, it never adds to the TXP. The newest entry drops in;
 * reduced motion shows it in place.
 */
export function TxpPile({ txp, pile }: { txp: bigint[]; pile: number }) {
  const shown = Math.min(pile, PILE_SHOWN);
  return (
    <div className="cut cut-card rc-prize rc-txp-card" role="group" aria-label={`Places earn ${txp.map((t) => `${t} TXP`).join(", ")}, fixed when the car left. ${pile} on the pile.`}>
      <p className="rc-prize-main">
        <span className="rc-prize-label">Last three off earn</span>
        <small>Fixed when the car left</small>
      </p>
      <ol className="rc-txp-places">
        {txp.map((t, i) => (
          <li key={i}>
            <span>{PLACE_WORDS[i]}</span> <b className="mono">{t.toString()} TXP</b>
          </li>
        ))}
      </ol>
      <p className="rc-pile" aria-hidden="true">
        <span className="rc-pile-gems">
          {Array.from({ length: shown }, (_, i) => (
            <span key={i} className={`rc-pile-gem${i === shown - 1 ? " drop" : ""}`} style={{ zIndex: i }}>
              <GemaMark size={14} />
            </span>
          ))}
          {pile > shown && <span className="rc-pile-more">+{pile - shown}</span>}
        </span>
        <small>{pile} on the pile</small>
      </p>
    </div>
  );
}

/** A Spectator's way into the next car: board it (signed in) or sign in first. */
function NextRide({ watch, actions, busy }: { watch: RailcarWatch; actions: RailcarActions; busy?: string | null }) {
  return (
    <>
      <Button variant="money" size="lg" block onClick={watch.signedIn ? actions.onBoard : actions.onSignIn} disabled={!!busy || (watch.signedIn && !!actions.boardDisabled)}>
        {busy === "board" ? "Boarding…" : "Play the next ride"}
      </Button>
      <p className="rc-caption">
        {watch.nextSeated === null ? "Boarding next: no car yet, you open it" : `Boarding next: ${watch.nextSeated} aboard`}
        {!watch.signedIn && <> · Sign in to board</>}
      </p>
    </>
  );
}

function Header({ entry, practice, onHowTo }: { entry: bigint; practice: boolean; onHowTo?: () => void }) {
  return (
    <header className="rc-head">
      <Link href="/play" className="cut cut-btn rc-ibtn" aria-label="Back to games">
        <ChevronLeft aria-hidden="true" />
      </Link>
      <div className="rc-title">
        <h1>Railcar</h1>
        <span className="cut cut-chip rc-entry">
          <GemaMark size={12} /> {fmtGemas(g(entry))}
        </span>
        {practice && <span className="cut cut-chip game-tag">Practice</span>}
      </div>
      <RailcarMenu onHowTo={onHowTo} />
    </header>
  );
}

/** A car that left but never started riding: the Gemas are safe and the refund has a time (core's refund_after). */
function delayedWords(d: { refundAt: number; refundOpen: boolean }, aboard: boolean): { title: string; line: string } {
  if (d.refundOpen) return { title: "Delayed, refund is open", line: aboard ? "This ride never started. Your entry is safe and is being refunded." : "This ride never started. Every entry is being refunded." };
  const by = refundByText(d.refundAt, Date.now());
  return {
    title: "Delayed",
    line: aboard
      ? `This ride should have started by now. Your entry is safe: if it has not started by ${by}, it is refunded. You can leave this page.`
      : `This ride should have started by now. If it has not started by ${by}, every entry is refunded.`,
  };
}

/** The game menu: How to play, the rulebook, vibration for the Tells (where the phone can), sound, full screen. */
function RailcarMenu({ onHowTo }: { onHowTo?: () => void }) {
  const vibration = useSyncExternalStore(railcarHaptics.subscribe, railcarHaptics.enabled, () => true);
  const canVibrate = useSyncExternalStore(railcarHaptics.subscribe, railcarHaptics.supported, () => false);
  const items: GameMenuItem[] = [
    ...(onHowTo ? [{ label: "How to play", icon: <BookOpen aria-hidden="true" />, onSelect: onHowTo }] : []),
    { label: "How Railcar works", icon: <ScrollText aria-hidden="true" />, href: "/docs/railcar" },
    ...(canVibrate
      ? [
          {
            label: vibration ? "Vibration on" : "Vibration off",
            icon: vibration ? <Vibrate aria-hidden="true" /> : <VibrateOff aria-hidden="true" />,
            checked: vibration,
            keepOpen: true,
            onSelect: () => {
              railcarHaptics.setEnabled(!vibration);
              if (!vibration) railcarHaptics.pulse([18]);
            },
          },
        ]
      : []),
  ];
  return <GameMenu className="rc-menu" items={items} leaveHref="/play" />;
}

/** "You", a simulated Practice rider's name, or a Player's own name. */
function Who({ r, className }: { r: Rider; className?: string }) {
  if (r.me || r.name) return <span className={className}>{r.me ? "You" : r.name}</span>;
  return <PlayerName account={r.account} className={className} />;
}

const SHOWN = 6;

/** The riders row. Boarding has no label (the count above says it) and shows nothing until someone is aboard. */
function Riders({ riders, label }: { riders: Rider[]; label: string | null }) {
  if (!riders.length) return null;
  const mine = riders.filter((r) => r.me);
  const ordered = [...mine, ...riders.filter((r) => !r.me)];
  const shown = ordered.slice(0, SHOWN);
  const more = ordered.length - shown.length;
  return (
    <div className="rc-riders">
      {label && <h2 className="rc-riders-h">{label}</h2>}
      <ul className="rc-strip">
        {shown.map((r) => (
          <li key={r.account} className={`rc-rider${r.me ? " me" : ""}`}>
            <span className="cut rc-av">
              <PlayerAvatar account={r.account} size={44} />
            </span>
            <Who r={r} className="rc-name" />
          </li>
        ))}
        {more > 0 && (
          <li className="rc-rider">
            <span className="cut rc-av rc-more">+{more}</span>
          </li>
        )}
      </ul>
    </div>
  );
}

// ---- Result (re1 Podium) -------------------------------------------------------------------------------------------

function RailcarResult({ view, actions, watch, practice }: { view: Extract<RailcarView, { phase: "result" }>; actions: RailcarActions; watch: RailcarWatch | null; practice: boolean }) {
  const places = view.rows.filter((r) => r.kind === "place");
  const rest = view.rows.filter((r) => r.kind !== "place");
  const mine = view.mine;
  return (
    <section className="rc rc-result" aria-label="Railcar result">
      <header className="rc-res-head">
        <div className="rc-res-top">
          <p className="rc-res-game">
            Railcar{practice && <span className="cut cut-chip game-tag">Practice</span>}
          </p>
          <Link href="/play" className="cut cut-btn rc-ibtn" aria-label="Back to games" title="Back to games">
            <X aria-hidden="true" />
          </Link>
        </div>
        <h1 className="rc-res-title">{mine?.headline ?? "Ride over"}</h1>
        {mine && practice && (
          <p className="rc-res-would">
            A real <GemaMark size={12} /> {fmtGemas(g(view.entry))} entry would have earned
          </p>
        )}
        {mine && view.outcome !== "refund" && (
          <p className={`rc-res-gets${mine.txp === 0n ? " lost" : ""}`}>
            {!practice && "You earn "}
            <b className="mono rc-res-txp">{mine.txp.toString()} TXP</b>
          </p>
        )}
      </header>
      <Track wallMs={view.wallMs} jumps={view.jumps} outcome={view.outcome} />
      <p className="rc-res-facts">
        {view.seated} Players · Entry <GemaAmount value={g(view.entry)} size="sm" /> {view.outcome === "refund" ? "returned" : "burned"}
      </p>
      {places.length > 0 && (
        <ol className="rc-podium">
          {places.map((r) => (
            <li key={r.account} className={`cut cut-card rc-plate p${r.place}${r.me ? " me" : ""}`}>
              <span className="cut rc-av">
                <PlayerAvatar account={r.account} size={48} />
              </span>
              <span className="rc-plate-n">{r.place}</span>
              <span className="rc-plate-who">
                <Who r={r} />
              </span>
              {!r.me && actions.onAddFriend ? (
                <button type="button" className="cut cut-btn rc-friend" aria-label="Add friend" title="Add friend" onClick={() => actions.onAddFriend?.(r.account)}>
                  <UserPlus aria-hidden="true" />
                </button>
              ) : (
                <span />
              )}
              <b className="mono rc-plate-txp">{r.txp.toString()} TXP</b>
            </li>
          ))}
        </ol>
      )}
      <ul className="rc-rows">
        {rest.map((r) => (
          <ResultLine key={r.account} r={r} />
        ))}
      </ul>
      <div className={`rc-res-acts${practice ? " practice" : ""}`}>
        {watch && !mine ? (
          <Button variant="money" size="lg" block onClick={watch.signedIn ? actions.onBoard : actions.onSignIn} disabled={watch.signedIn && !!actions.boardDisabled}>
            Play the next ride
          </Button>
        ) : (
          <Button variant="money" size="lg" block onClick={actions.onPlayAgain}>
            {mine ? "Play again" : "Play Railcar"}
          </Button>
        )}
        {practice ? (
          <Button size="lg" block href="/play/railcar">
            Ride for real
          </Button>
        ) : (
          <Button size="lg" block onClick={actions.onShare}>
            Share
          </Button>
        )}
      </div>
    </section>
  );
}

const ROW_WORD: Record<ResultRow["kind"], string> = { early: "jumped early", aboard: "aboard", refund: "refunded", place: "" };

function ResultLine({ r }: { r: ResultRow }) {
  return (
    <li className={`cut cut-card rc-row ${r.kind}${r.me ? " me" : ""}`}>
      <span className="cut rc-av sm">
        <PlayerAvatar account={r.account} size={32} />
      </span>
      <span className="rc-row-who">
        <Who r={r} /> <span className="rc-row-word">{ROW_WORD[r.kind]}</span>
      </span>
    </li>
  );
}

/** Where the bomb went off and when each Player Jumped, on one strip from 0:00 to the end. */
function Track({ wallMs, jumps, outcome }: { wallMs: number; jumps: { account: string; ms: number; me: boolean }[]; outcome: "placed" | "refund" }) {
  const end = Math.max(wallMs, ...jumps.map((j) => j.ms), 1);
  const at = (ms: number) => `${(ms / end) * 100}%`;
  return (
    <figure className="rc-track" aria-label={`The bomb at ${clock(wallMs)}`}>
      <div className="rc-track-line">
        {jumps.map((j) => (
          <span key={j.account} className={`rc-track-jump${j.me ? " me" : ""}`} style={{ left: at(j.ms) }} title={clock(j.ms)} />
        ))}
        {outcome === "placed" && <span className="rc-track-wall" style={{ left: "100%" }} />}
      </div>
      <figcaption className="rc-track-ends">
        <span className="mono">0:00</span>
        <span className="mono">{outcome === "placed" ? `Bomb ${clock(wallMs)}` : clock(wallMs)}</span>
      </figcaption>
    </figure>
  );
}
