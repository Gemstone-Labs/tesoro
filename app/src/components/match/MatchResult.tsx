"use client";

import Image from "next/image";
import Link from "next/link";
import { Share2 } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Button, CheckIcon, GemaMark, GemaUsd, MinusIcon, XIcon, type BustName } from "@/components/ui";
import { usePlayerLabel } from "@/components/account/Player";
import { gameQuery } from "@/lib/game-params";
import { recordIncluding } from "@/lib/friends/record";
import { useRecordRows } from "@/lib/friends/useRecordRows";
import { art } from "@/lib/art";
import { fmtGemas } from "@/lib/format";
import { winTxp } from "@/lib/tournament/win";
import { setFullScreen } from "@/games/fx";
import { AddFriendButton } from "@/components/friends/AddFriendButton";
import { useFriends } from "@/lib/friends/FriendsProvider";
import type { GameId } from "@/lib/mock";
import { GAME_NAMES } from "@/lib/mock";
import { postUrl, winPath, winShareText } from "@/lib/win-card";
import { refundCopy } from "@/lib/chain/match-status";
import { MomentOverlay } from "./MomentOverlay";
import { Odometer, Shards } from "./ResultMotion";
import "./match.css";

export type Outcome = "won" | "lost" | "draw" | "refunded";

export interface MatchResultProps {
  game: GameId;
  outcome: Outcome;
  /** The Gema change for whoever is looking (the Player's, or the Backer's when `role` is backer). */
  delta: number;
  entry: number;
  role: "player" | "backer";
  backed: boolean;
  /** A line under the tiles about how the game ended (Trading Duel: the closing price). */
  scoreNote?: string;
  playAgainHref: string;
  /** Trading Duel: the asset index, so a Challenge from the result trades the same one. */
  asset?: number | null;
  /** The opponent of this Match, when known: Add a friend. */
  opponent?: string | null;
  /** A private Match (a Challenge): the winner takes both entries and earns no TXP. */
  isPrivate?: boolean;
  /** TXP this Match gave the Player (a public win: 100 per Gema of entry); null while unknown. */
  txp?: number | null;
  /** This page sent the cancel that ended the Match. */
  cancelled?: boolean;
  /** Show the win overlay once per key (the Match id); without one it shows on every mount. */
  momentKey?: string;
  /** The Match id. */
  matchId?: string;
  /** How a Backing paid out (BackingSplit), for backed Matches. */
  split?: ReactNode;
  /** Extra footer content (transactions, notes). */
  children?: ReactNode;
}

export const RULES: Record<GameId, { chip: string; line: string }> = {
  "block-puzzle": { chip: "Same pieces", line: "90 seconds · higher score wins" },
  holdem: { chip: "Heads-up", line: "Turbo blinds · last stack standing" },
  "trading-duel": { chip: "Live prices", line: "2.5 minutes · more points wins" },
  vanguard: { chip: "Hidden ranks", line: "10 seconds a move · capture the Supply Truck" },
};

const HERO: Record<GameId, string> = { "block-puzzle": art.blockPuzzleHero, holdem: art.holdemHero, "trading-duel": art.tradingDuelHero, vanguard: art.vanguardHero };

type Css = CSSProperties & Record<`--${string}`, string | number>;

/** The moment overlay's bust: only for wins (a Player's, or a Backer's backed win). Nothing else gets the overlay. */
function momentBust(p: MatchResultProps): { bust: BustName; title: string } | null {
  if (p.outcome !== "won") return null;
  if (p.role === "backer" && p.backed) return { bust: "duoWin", title: "Backed win" };
  return p.role === "player" ? { bust: "himWin", title: "You won" } : null;
}

/** The TXP tile: what this Match added to the Player's TXP in the current Tournament, linking to the Wallet that shows the total. */
function TxpTile({ txp, delay }: { txp: number; delay: string }) {
  return (
    <Link href="/wallet" className="cut cut-card mr-tile mr-rise link" style={{ "--d": delay } as Css}>
      <span>This Tournament</span>
      <b>+{txp.toLocaleString("en-US")} TXP</b>
      <small>Wallet <span aria-hidden="true">→</span></small>
    </Link>
  );
}

/** My record against this opponent, all games, counting this Match; blank while the history loads. Links to a Challenge for the same Game and entry. */
function RecordTile({ opponent, game, asset, entry, matchId, outcome, delay }: { opponent: string; game: GameId; asset?: number | null; entry: number; matchId: string; outcome: "won" | "lost" | "draw"; delay: string }) {
  const rows = useRecordRows();
  const name = usePlayerLabel(opponent);
  const rec = rows ? recordIncluding(rows, opponent, { id: matchId, result: outcome }) : null;
  const body = (
    <>
      <span>vs {name}</span>
      {rec ? <b>{rec.won} – {rec.lost}{rec.draws > 0 && <small>{rec.draws} {rec.draws === 1 ? "draw" : "draws"}</small>}</b> : <b aria-busy="true">&nbsp;</b>}
      <small>Challenge <span aria-hidden="true">→</span></small>
    </>
  );
  return <Link href={`/play/challenge?${gameQuery(game, asset)}entry=${entry}&opponent=${opponent}`} className="cut cut-card mr-tile mr-rise link" style={{ "--d": delay } as Css}>{body}</Link>;
}

/**
 * The Match result, every game: a poster over the game's key art (the outcome in giant letters, the Gema change rolling
 * in, or the TXP a public win earned), a strip of tiles (TXP, record) and the actions. A win first gets the short character
 * overlay (MomentOverlay); the poster's motion waits for it to close. A Player's loss has the calm `him-lose` bust on
 * the poster itself, in colour over the drained art: no overlay, nothing between the Player and Play again. Won Gemas are claims on the loser's Source, so a
 * win always says so and links to the Wallet: never implies cash in hand. Reduced motion shows the finished screen.
 */
/** The post a winner shares: the Gemas a private win took, or the TXP a public one earned. */
export const resultShareText = (game: GameId, entry: number, delta: number, txp: number) => winShareText({ game, gemas: Math.max(delta, 0), entry, txp });

export function MatchResult(p: MatchResultProps) {
  const { outcome, role, backed, delta } = p;
  const friends = useFriends();
  // Play again takes the whole row once you are Friends (or while the list loads, so the button never appears and then vanishes).
  const offerFriend = !!p.opponent && friends.status !== "loading" && friends.relation(p.opponent) !== "friend";
  const won = outcome === "won";
  const lost = outcome === "lost";
  const neutral = !won && !lost;
  const moment = momentBust(p);
  // the poster holds its first frame while the win overlay shows
  const [held, setHeld] = useState(moment !== null);
  // The game's window cover ends with the game: the result sits inside the app shell (sidebar, bottom navbar).
  useEffect(() => setFullScreen(false), []);

  const status = won ? "Won" : lost ? "Lost" : outcome === "draw" ? "Draw" : "Refunded";
  const Icon = won ? CheckIcon : lost ? XIcon : MinusIcon;
  const word = won ? "You won" : lost ? "You lost" : status;
  // A public win burns the entry for TXP: the TXP is the headline, not the Gemas.
  const txpWin = won && !p.isPrivate && role === "player";
  const txp = txpWin ? (p.txp ?? winTxp(p.entry)) : 0;
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const amount = txpWin ? `+${txp.toLocaleString("en-US")}` : neutral ? fmtGemas(p.entry) : `${sign}${fmtGemas(Math.abs(delta))}`;
  const amountLabel = backed ? (role === "backer" ? "Your return" : "Your share") : null;

  // Only a public Match earns TXP; a refund or a private Match has none to show.
  const record = outcome !== "refunded" && role === "player" && p.opponent && p.matchId ? { opponent: p.opponent, matchId: p.matchId, outcome } : null;

  return (
    <>
      <div className={`mr ${outcome}${held ? " held" : ""}`}>
        <h1 className="sr-only">Match result: {status}</h1>

        <section className="cut cut-frame mr-poster" aria-label={`Match result: ${status}`}>
          <Image className="mr-art" src={HERO[p.game]} alt="" fill sizes="(min-width: 1024px) 1100px, 100vw" priority />
          <span className="mr-shade" aria-hidden="true" />
          {won && <Shards n={34} kind="rain" delay={600} />}
          {lost && role === "player" && (
            <Image className="mr-char" src={art.guide.himLose.src} alt="" width={art.guide.himLose.w} height={art.guide.himLose.h} sizes="(min-width: 640px) 420px, 140px" />
          )}
          <div className="mr-copyblock">
            <span className="mr-kicker mr-in" style={{ "--d": "100ms" } as Css}>
              <span className={`mr-status-icon ${outcome}`}><Icon /></span>
              <span>{status} · {GAME_NAMES[p.game]}</span>
            </span>
            <p className="mr-word" aria-hidden="true">
              {[...word.toUpperCase()].map((c, i) => (
                <span key={i} style={{ "--i": i } as Css}>{c === " " ? " " : c}</span>
              ))}
            </p>
            <div className="mr-amount">
              {amountLabel && <span className="mr-amount-label">{amountLabel}</span>}
              <span className="mr-fig">
                {!lost && !txpWin && <GemaMark size={64} />}
                <Odometer text={amount} delay={won ? 650 : 500} className={won ? "facet" : ""} />
                <small>{txpWin ? "TXP" : `Gemas${neutral ? " back" : ""}`}</small>
              </span>
              {!txpWin && <GemaUsd className="mr-usd" value={neutral ? p.entry : Math.abs(delta)} />}
            </div>
            <div className="mr-in mr-notes" style={{ "--d": "1400ms" } as Css}>
              {backed && role === "player" ? (
                <p className="mr-copy strong">You never owe anything, win or lose: your Backer&apos;s Gemas funded this entry.</p>
              ) : txpWin ? (
                <p className="mr-copy">Your TXP are your chances in this Tournament&apos;s prize draw.</p>
              ) : won && p.isPrivate ? (
                <p className="mr-copy">Private Match: you took both entries.</p>
              ) : outcome === "draw" ? (
                <p className="mr-copy">Equal scores: both entries were returned.</p>
              ) : outcome === "refunded" ? (
                <p className="mr-copy">{refundCopy({ unjoined: !p.opponent, cancelled: !!p.cancelled })}</p>
              ) : null}
            </div>
            {won && role === "player" && p.matchId && (
              <div className="mr-in mr-share" style={{ "--d": "1500ms" } as Css}>
                <Button
                  size="lg"
                  icon={<Share2 aria-hidden="true" />}
                  onClick={() => {
                    const url = `${window.location.origin}${winPath(p.matchId!)}`;
                    window.open(postUrl(resultShareText(p.game, p.entry, delta, txp), url), "_blank", "noopener,noreferrer");
                  }}
                >
                  Share your win
                </Button>
              </div>
            )}
          </div>
        </section>

        {(txpWin || record) && (
          <div className="mr-tiles">
            {txpWin && <TxpTile txp={txp} delay="1100ms" />}
            {record && <RecordTile {...record} game={p.game} asset={p.asset} entry={p.entry} delay="1190ms" />}
          </div>
        )}
        {p.scoreNote && <p className="note">{p.scoreNote}</p>}
        {p.split && <div className="mr-split mr-rise" style={{ "--d": "1600ms" } as Css}>{p.split}</div>}

        <div className="mr-actions mr-rise" style={{ "--d": "1700ms" } as Css}>
          {role === "backer" ? (
            <Button variant="money" size="lg" href="/backing">Back a Player</Button>
          ) : (
            <div className="mr-pair">
              <Button variant="money" size="lg" href={p.playAgainHref}>Play again</Button>
              {p.opponent && offerFriend && <AddFriendButton account={p.opponent} size="lg" />}
            </div>
          )}
        </div>
        {p.children}
      </div>
      {moment && <MomentOverlay bust={moment.bust} title={moment.title} amount={Math.abs(delta)} momentKey={p.momentKey} onDone={() => setHeld(false)} />}
    </>
  );
}
