"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Button, CountUp, Sheet } from "@/components/ui";
import { useGuideHidden } from "@/components/guide/Guide";
import { NO_CARD, NO_WINNER, PHASE, SPLIT, STATUS, tesoroAccountPda, type Action, type Table } from "./chain";
import { EMPTY_LOG, stepHandLog, type HandLog } from "./handlog";
import { HandLogView, type LogPlayer } from "./HandLogView";
import { FlipCard, type FlipState } from "./cards";
import { centre, flyFrom } from "./motion";
import { inPlay, turnOf } from "./rules";
import { ActionBar } from "./ActionBar";
import { ChipStack } from "./ChipStack";
import { Seat } from "./Seat";
import { bestHand, resultSummary } from "./reading";
import { FOLD_CHIPS_AT, SHOWDOWN_CHIPS_AT, STREET_LEAD, STREET_MS, runoutOffset, useTableFeed } from "./useTableFeed";
import { PACE, paced } from "./pace";
import { Handshake, Trophy, Flag, ScrollText } from "lucide-react";
import { Arena, Callout, GameMenu, prefersReducedMotion, sfx } from "../fx";
import { PracticePauseButton, PracticePauseOverlay } from "../fx/PracticePause";
import type { GameMenuItem } from "../fx/GameActions";
import { art } from "@/lib/art";
import "./holdem.css";

const chips = (n: bigint | number) => Number(n).toLocaleString("en-US");
const STREET = ["Shuffling", "Preflop", "Flop", "Turn", "River", ""];
/** Gap between cards leaving the deck, the gap between board cards, and how long a card travels before it turns, ms. */
const DEAL_GAP = paced(110);
const CARD_GAP = paced(140);
const TURN_AFTER = paced(440);

const secondsLeft = (deadline: number, offsetMs: number) => Math.ceil(deadline - (Date.now() + offsetMs) / 1000);

/**
 * Whole seconds left until `deadline` (unix seconds, on a clock `offsetMs` ahead of the browser's), as the table shows them. The table re-renders when that number
 * changes, once a second, and not in between. `null` (Practice: no turn clock) runs no timer.
 */
function useSecondsLeft(deadline: number | null, offsetMs: number): number {
  const [shown, setShown] = useState(() => ({ deadline, secs: deadline === null ? 0 : secondsLeft(deadline, offsetMs) }));
  if (shown.deadline !== deadline) setShown({ deadline, secs: deadline === null ? 0 : secondsLeft(deadline, offsetMs) });
  useEffect(() => {
    if (deadline === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const secs = secondsLeft(deadline, offsetMs);
      setShown((cur) => (cur.deadline === deadline && cur.secs === secs ? cur : { deadline, secs }));
      // The number drops to `secs - 1` the moment `deadline - now` reaches it.
      timer = setTimeout(tick, Math.max(1, (deadline - secs + 1) * 1000 - Date.now() - offsetMs));
    };
    tick();
    return () => clearTimeout(timer);
  }, [deadline, offsetMs]);
  return shown.deadline === deadline ? shown.secs : 0;
}

/** The hand log, inferred by this client from table reads (handlog.ts). */
function useHandLog(t: Table, seat: 0 | 1): HandLog {
  const [log, setLog] = useState<HandLog>(EMPTY_LOG);
  useEffect(() => {
    const timer = setTimeout(() => setLog((cur) => stepHandLog(cur, t, seat)), 0);
    return () => clearTimeout(timer);
  }, [t, seat]);
  return log;
}

/** This Player's two cards for each hand seen, so the hand log can show them after the hand. */
function useHoles(hole: { handNo: number; cards: [number, number] } | null): Record<number, [number, number]> {
  const [holes, setHoles] = useState<Record<number, [number, number]>>({});
  const known = hole ? holes[hole.handNo] : undefined;
  if (hole && (known?.[0] !== hole.cards[0] || known?.[1] !== hole.cards[1])) {
    setHoles((cur) => ({ ...cur, [hole.handNo]: hole.cards }));
  }
  return holes;
}

interface Props {
  table: Table;
  seat: 0 | 1;
  hole: { handNo: number; cards: [number, number] } | null;
  busy: string | null;
  /** The Match is over: no clock, no actions. */
  ended: boolean;
  onAct: (a: Action, label: string) => void;
  onClaim: () => void;
  /** How far the rollup's clock runs ahead of this browser's, ms: the turn clock counts on the rollup's. */
  clockOffsetMs?: number;
  /** Local practice against the bot: no turn clock, no addresses. */
  practice?: boolean;
  /** Shown over the table a few seconds after the last hand (the practice Match result). */
  endPanel?: React.ReactNode;
  /** A failed action, shown on the table (the page around it is hidden in full screen). */
  error?: string | null;
  /** Practice only: pause the game, with extra actions on the pause card after Hand log. */
  pause?: { paused: boolean; onToggle: () => void; items?: GameMenuItem[] };
}

/**
 * The Hold'em table for one Player: the octagonal table with both seats, the pot and the board, the action bar below, and
 * above it only the blinds and the ⋯ menu (sound, full screen, Hand log, Leave). No sentences during play: whose turn it
 * is shows as the ring on that seat. Chips are neutral steel discs and mono numbers: they are scorekeeping, not Gemas.
 */
/** The ⋯ menu with the Hand log in it. Leave only in Practice: a live Match is left from the browser or the nav after it. */
function TableMenu({ onLog, leaveHref }: { onLog: () => void; leaveHref?: string }) {
  return <GameMenu className="hdx-menu" items={[{ label: "Hand log", icon: <ScrollText aria-hidden="true" />, onSelect: onLog }]} leaveHref={leaveHref} />;
}

export function HoldemTable({ table: t, seat, hole, busy, ended, onAct, onClaim, clockOffsetMs = 0, practice, endPanel, error, pause }: Props) {
  const opp = 1 - seat;
  const [walletA, walletB] = t.players.map((p) => p.toBase58());
  // The table holds wallets; every other screen shows a Player by their Account key.
  const accounts = useMemo(
    () => (practice ? [] : [walletA, walletB].map((w) => tesoroAccountPda(new PublicKey(w)).toBase58())),
    [practice, walletA, walletB],
  );
  const playing = inPlay(t);
  const turn = turnOf(t);
  const myTurn = turn === seat;
  // A closed street waits for its reveal: no turn, no clock and no timeout to claim until the cards are shown.
  const showing = playing && t.revealOwed;
  const clockOff = !!practice || showing;
  const between = !ended && t.status === STATUS.live && t.phase === PHASE.shuffle;
  const lh = t.lastHand;
  const showLast = (between || ended || t.phase === PHASE.none) && lh.handNo > 0;
  const remaining = useSecondsLeft(clockOff ? null : t.deadline, clockOffsetMs);
  const total = t.phase === PHASE.shuffle ? 60 : 30;
  const expired = !clockOff && !ended && t.status === STATUS.live && remaining < -1;
  const log = useHandLog(t, seat);
  const holes = useHoles(hole);
  const [logOpen, setLogOpen] = useState(false);
  const feed = useTableFeed(t);
  useGuideHidden(!ended);

  const board = playing ? t.board : showLast ? lh.board : t.board;
  const shownMine = showLast && lh.showdown && lh.shown[seat][0] !== NO_CARD ? lh.shown[seat] : null;
  const myCards = hole && (playing ? hole.handNo === t.handNo : hole.handNo === lh.handNo) ? hole.cards : playing ? null : shownMine;
  const oppCards: [number, number] | null = playing
    ? null
    : showLast && lh.showdown && lh.shown[opp][0] !== NO_CARD
      ? lh.shown[opp]
      : null;

  const level = `${chips(t.smallBlind)} / ${chips(t.bigBlind)}`;
  const sbSeat = t.dealer;
  const ringFraction = clockOff ? 1 : Math.min(1, Math.max(0, remaining / total));
  const ringLow = !clockOff && remaining <= 10;
  const bots = art.avatars;
  const logPlayers = useMemo(() => {
    const ps: [LogPlayer, LogPlayer] = [{ label: "Opponent" }, { label: "Opponent" }];
    ps[seat] = practice ? { picture: bots[2], label: "You" } : { account: accounts[seat], label: "You" };
    ps[1 - seat] = practice ? { picture: bots[6], label: "Bot" } : { account: accounts[1 - seat], label: "Opponent" };
    return ps;
  }, [practice, accounts, seat, bots]);

  // Where things are on screen, so cards leave the deck, chips sweep into the pot and the dealer button slides.
  const deckRef = useRef<HTMLDivElement>(null);
  const potRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const betSpots = useRef<[{ amount: bigint; at: { x: number; y: number } } | null, { amount: bigint; at: { x: number; y: number } } | null]>([null, null]);
  const sweptBatch = useRef(0);
  const wonBatch = useRef(0);
  const dealerAt = useRef<{ seat: number; x: number; y: number } | null>(null);
  const [ghosts, setGhosts] = useState<{ id: number; amount: bigint; x: number; y: number; dx: number; dy: number; delay: number }[]>([]);
  const batch = feed.batch;

  // Spots are kept relative to the table, so scrolling or resizing between reads cannot leave them stale.
  const origin = () => {
    const r = tableRef.current?.getBoundingClientRect();
    return { x: r?.left ?? 0, y: r?.top ?? 0 };
  };

  useLayoutEffect(() => {
    // Chips that were in front of a seat before this read go to the pot (the bets are already gone from the DOM).
    const sweeps = batch?.events.some((e) => e.type === "sweep");
    const pot = potRef.current?.getBoundingClientRect();
    if (batch && batch.id !== sweptBatch.current && sweeps && pot && !prefersReducedMotion()) {
      sweptBatch.current = batch.id;
      const to = centre(pot);
      const o = origin();
      const made = ([0, 1] as const).flatMap((i) => {
        const b = betSpots.current[i];
        if (!b) return [];
        const x = b.at.x + o.x;
        const y = b.at.y + o.y;
        return [{ id: batch.id * 10 + i, amount: b.amount, x, y, dx: to.x - x, dy: to.y - y, delay: paced(80) }];
      });
      if (made.length) {
        setGhosts((g) => [...g, ...made]);
        const ids = made.map((m) => m.id);
        setTimeout(() => setGhosts((g) => g.filter((x) => !ids.includes(x.id))), paced(800));
      }
    }
    // At the end of a hand the pot slides to the winner's stack (to both on a split).
    const result = batch?.events.find((e) => e.type === "result");
    if (batch && result && result.type === "result" && batch.id !== wonBatch.current && pot && !prefersReducedMotion()) {
      wonBatch.current = batch.id;
      const from = centre(pot);
      const winners = result.winner === "split" ? [0, 1] : [result.winner];
      const delay = runoutOffset(batch.events) + (result.how === "showdown" ? SHOWDOWN_CHIPS_AT : FOLD_CHIPS_AT);
      const made = winners.flatMap((w) => {
        const el = tableRef.current?.querySelector<HTMLElement>(`[data-seat="${w}"]`);
        if (!el) return [];
        const to = centre(el.getBoundingClientRect());
        return [{ id: batch.id * 10 + 5 + w, amount: result.winner === "split" ? result.pot / 2n : result.pot, x: from.x, y: from.y, dx: to.x - from.x, dy: to.y - from.y, delay }];
      });
      if (made.length) {
        setGhosts((g) => [...g, ...made]);
        const ids = made.map((m) => m.id);
        setTimeout(() => setGhosts((g) => g.filter((x) => !ids.includes(x.id))), delay + paced(900));
      }
    }
    const o = origin();
    betSpots.current = [0, 1].map((i) => {
      const el = tableRef.current?.querySelector<HTMLElement>(`[data-bet="${i}"]`);
      if (!el || t.bets[i] <= 0n) return null;
      const c = centre(el.getBoundingClientRect());
      return { amount: t.bets[i], at: { x: c.x - o.x, y: c.y - o.y } };
    }) as typeof betSpots.current;

    // The dealer button slides to the new dealer.
    const d = tableRef.current?.querySelector<HTMLElement>(".hd-btn");
    if (d) {
      const c = centre(d.getBoundingClientRect());
      const prev = dealerAt.current;
      if (prev && prev.seat !== t.dealer) flyFrom(d, { x: prev.x + o.x, y: prev.y + o.y }, { duration: paced(600), spin: 180, scale: 1 });
      dealerAt.current = { seat: t.dealer, x: c.x - o.x, y: c.y - o.y };
    }
  }, [batch, t]);

  // Sound follows the same events as the motion.
  useEffect(() => {
    if (!batch) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, cue: Parameters<typeof sfx>[0]) => timers.push(setTimeout(() => sfx(cue), ms));
    let streetIndex = 0;
    for (const e of batch.events) {
      if (e.type === "action") at(0, e.kind === "check" ? "check" : e.kind === "fold" ? "fold" : "chip");
      else if (e.type === "sweep") at(paced(120), "chip");
      else if (e.type === "deal") {
        [0, 1, 2, 3].forEach((k) => at(k * DEAL_GAP, "deal"));
        at(paced(1000), "flip");
      } else if (e.type === "street") {
        const base = STREET_LEAD + streetIndex * STREET_MS;
        streetIndex++;
        e.cards.forEach((_, k) => {
          at(base + k * CARD_GAP, "deal");
          at(base + k * CARD_GAP + TURN_AFTER, "flip");
        });
      } else if (e.type === "result") {
        const showdown = e.how === "showdown";
        const t0 = runoutOffset(batch.events) + paced(showdown ? 800 : 200);
        if (showdown) at(t0 - paced(300), "flip");
        at(t0, e.winner === "split" ? "chip" : e.winner === seat ? "win" : "lose");
        at(t0 + paced(showdown ? 700 : 250), "chip");
      }
    }
    return () => timers.forEach(clearTimeout);
  }, [batch, seat]);

  const fresh = batch?.events ?? [];
  const dealtNow = fresh.some((e) => e.type === "deal");
  const holeFly = (order: number) => (dealtNow ? { deck: deckRef, delay: order * DEAL_GAP } : null);
  // Each street dealt in the latest read: where its cards land on the board and when. A run-out deals them one street after another.
  const boardPlan = new Map<number, { delay: number; turn: number }>();
  fresh
    .filter((e) => e.type === "street")
    .forEach((e, k) => {
      if (e.type !== "street") return;
      const from = e.street === "flop" ? 0 : e.street === "turn" ? 3 : 4;
      for (let j = 0; j < e.cards.length; j++) {
        const delay = STREET_LEAD + k * STREET_MS + j * CARD_GAP;
        boardPlan.set(from + j, { delay, turn: delay + TURN_AFTER });
      }
    });
  const boardFly = (i: number) => {
    const p = boardPlan.get(i);
    return p ? { fly: { deck: deckRef, delay: p.delay }, turn: p.turn } : null;
  };
  const revealAt = fresh.some((e) => e.type === "result") ? runoutOffset(fresh) : 0;
  const showdown = showLast && lh.showdown && lh.result !== NO_WINNER;
  const hands = showdown ? ([bestHand(lh.shown[0], lh.board), bestHand(lh.shown[1], lh.board)] as const) : null;
  const winners = !showLast || lh.result === NO_WINNER ? [] : lh.result === SPLIT ? [0, 1] : [lh.result];
  const five = new Set(hands ? winners.flatMap((w) => hands[w].cards) : []);
  const markFor = (card?: number | null): "win" | "dim" | null => (!hands || card === undefined || card === null || card >= NO_CARD ? null : five.has(card) ? "win" : "dim");
  const summary = showLast && lh.result !== NO_WINNER ? resultSummary(lh, seat, hands) : null;
  const tagFor = (i: number) => (!summary ? null : lh.result === SPLIT ? "Split" : lh.result === i ? "Winner" : null);
  const dealingMine = feed.dealing && playing;
  const dealtHand = playing ? t.handNo : lh.handNo;
  const oppState: FlipState = oppCards ? "up" : playing ? "down" : "empty";
  // The hand label only counts board cards the Player can already see turned over.
  const seenBoard = feed.boardBusy ? board.filter((c) => c < 52).slice(0, Math.max(0, board.filter((c) => c < 52).length - boardPlan.size)) : board;
  const myHand = myCards && (playing || showLast) && !(feed.dealing && playing) ? bestHand(myCards, seenBoard).name : null;
  const oppHand = hands ? hands[opp].name : null;

  return (
    <Arena game="holdem" autoFull={!ended}>
    <section className="hdx" aria-label="Hold'em table" style={{ ["--pace" as string]: PACE }}>
      <header className="cut cut-card hdx-head" aria-label="Table">
        <h1 className="sr-only">Buckshot Hold&apos;em, hand {t.handNo}</h1>
        <span className="hdx-level" aria-label={`Blinds ${level}`}>
          <small>Blinds</small> <span className="mono">{level.replace(" / ", "/")}</span>
        </span>
        {practice && <span className="cut cut-chip game-tag">Practice</span>}
        {!ended && t.status === STATUS.live && (
          <span className="sr-only" role="status">
            {t.phase === PHASE.shuffle ? `Dealing hand ${t.handNo}` : showing ? "Showing the cards" : myTurn ? "Your turn" : "Opponent's turn"}
            {playing ? `, ${STREET[t.phase]}` : ""}
          </span>
        )}
        {expired && !myTurn && (
          <span className="hdx-claim">
            <Button size="sm" onClick={onClaim} disabled={busy !== null}>
              {busy === "claim_timeout" ? "Claiming…" : "Claim timeout"}
            </Button>
          </span>
        )}
        {practice && pause && <PracticePauseButton paused={pause.paused} onToggle={pause.onToggle} disabled={ended} />}
        <TableMenu onLog={() => setLogOpen(true)} leaveHref={practice ? "/play" : undefined} />
      </header>
      {practice && pause?.paused && (
        <PracticePauseOverlay onResume={pause.onToggle} leaveHref="/play"
          items={[{ label: "Hand log", icon: <ScrollText aria-hidden="true" />, onSelect: () => setLogOpen(true) }, ...(pause.items ?? [])]} />
      )}
      {error && <p className="status err hdx-error" role="alert">{error}</p>}

      <div className="hdx-stage" style={{ ["--rv" as string]: `${revealAt}ms` }}>
        <div className="hdx-table" ref={tableRef}>
          <div className="hdx-surface" aria-hidden="true">
            <div className="hdx-rim">
              <div className="hdx-bed" />
            </div>
          </div>
          <div className="hdx-deck" ref={deckRef} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div className="hdx-felt" data-how={showdown ? "showdown" : "fold"}>
            <Seat
              who="Opponent"
              address={practice ? "Bot" : undefined}
              account={practice ? undefined : accounts[opp]}
              picture={practice ? bots[6] : undefined}
              linked={ended}
              stack={t.stacks[opp] - (feed.settle?.award[opp] ?? 0n)}
              bet={t.bets[opp]}
              dealer={sbSeat === opp}
              active={turn === opp}
              fraction={ringFraction}
              low={ringLow}
              allIn={playing && t.stacks[opp] === 0n}
              missed={t.missed[opp]}
              say={feed.say[opp]}
              label={oppHand}
              tag={tagFor(opp)}
              index={opp}
            >
              {[0, 1].map((i) => (
                <FlipCard key={`o${dealtHand}-${i}`} card={oppCards?.[i]} state={oppState} fly={holeFly(i === 0 ? 0 : 2)} turnDelay={revealAt + i * paced(120)} mark={markFor(oppCards?.[i])} />
              ))}
            </Seat>

            <div className="hdx-mid">
              <div ref={potRef} className="hdx-potslot">
                {summary ? (
                  <div className={`cut hdx-win ${summary.outcome}`} role="status" aria-label={`${summary.title}. ${summary.detail}`}>
                    <span className="hdx-win-icon" aria-hidden="true">
                      {summary.outcome === "win" ? <Trophy size={22} /> : summary.outcome === "split" ? <Handshake size={22} /> : <Flag size={22} />}
                    </span>
                    <span className="hdx-win-t">
                      {ended && <span className="hdx-win-k">Final hand</span>}
                      <b>{summary.title}</b>
                      <span>{summary.detail}</span>
                    </span>
                  </div>
                ) : (
                <div className="cut hdx-pot mono" aria-label={`Pot ${chips(t.pot)} Chips`}>
                  <ChipStack amount={t.pot} piles={t.pot > 1500n ? 3 : t.pot > 400n ? 2 : 1} />
                  <span className="hdx-pot-t">
                    <span className="hdx-pot-l">Pot</span>
                    <b>
                      <CountUp value={Number(t.pot)} format={chips} />
                    </b>
                  </span>
                </div>
                )}
              </div>
              <div className="hdx-board" role="group" aria-label="Board">
                {[0, 1, 2, 3, 4].map((i) => {
                  const f = boardFly(i);
                  const known = board[i] !== undefined && board[i] < 52;
                  return <FlipCard key={`b${t.handNo}-${i}`} card={board[i]} state={known ? "up" : "empty"} size="lg" fly={f?.fly} turnDelay={f?.turn ?? 0} mark={markFor(board[i])} />;
                })}
              </div>
            </div>

            <Seat
              who="You"
              account={practice ? undefined : accounts[seat]}
              picture={practice ? bots[2] : undefined}
              stack={t.stacks[seat] - (feed.settle?.award[seat] ?? 0n)}
              bet={t.bets[seat]}
              dealer={sbSeat === seat}
              active={myTurn}
              fraction={ringFraction}
              low={ringLow}
              allIn={playing && t.stacks[seat] === 0n}
              missed={t.missed[seat]}
              say={feed.say[seat]}
              label={myHand}
              tag={tagFor(seat)}
              index={seat}
              mine
            >
              {[0, 1].map((i) => (
                <FlipCard
                  key={`m${hole?.handNo ?? 0}-${i}`}
                  card={myCards?.[i]}
                  state={myCards ? (dealingMine ? "down" : "up") : playing ? "down" : "empty"}
                  size="lg"
                  fly={holeFly(i === 0 ? 1 : 3)}
                  turnDelay={i * CARD_GAP}
                  mark={markFor(myCards?.[i])}
                />
              ))}
            </Seat>
          </div>
          {feed.banner && (
            <div className="hdx-banner">
              <Callout key={feed.banner.id} text={feed.banner.text} duration={paced(1100)} className="hdx-banner-host" />
            </div>
          )}
          {feed.toast && (
            <div className="hdx-toast">
              <Callout key={feed.toast.id} text={feed.toast.text} tone="warn" duration={paced(2400)} className="hdx-toast-host" />
            </div>
          )}
        </div>
        {ended && endPanel && (
          <div className="hdx-end" role="dialog" aria-label="Match over">
            {endPanel}
          </div>
        )}
        {ghosts.map((g) => (
          <div key={g.id} className="hd-ghost" style={{ left: g.x, top: g.y, animationDelay: `${g.delay}ms`, ["--dx" as string]: `${g.dx}px`, ["--dy" as string]: `${g.dy}px` }} aria-hidden="true">
            <ChipStack amount={g.amount} />
          </div>
        ))}
      </div>

      {!ended && (
        <ActionBar key={`${t.handNo}-${t.phase}`} table={t} seat={seat} enabled={myTurn && busy === null} busy={busy} onAct={onAct} />
      )}
      <Sheet open={logOpen} onClose={() => setLogOpen(false)} title="Hand log" className="hdx-logsheet">
        <div className="hdx-log-body">
          <HandLogView log={log} seat={seat} players={logPlayers} holes={holes} />
        </div>
      </Sheet>

    </section>
    </Arena>
  );
}
