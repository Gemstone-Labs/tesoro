"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo, useState, type PointerEvent } from "react";
import { Clock, Users } from "lucide-react";
import { HowToPlay, HowToPlayTab } from "@/components/how-to-play";
import { ENTRY_SIZES, GemaMark } from "@/components/ui";
import { CheckIcon, MinusIcon, XIcon } from "@/components/ui/icons";
import { useAccount } from "@/lib/account";
import { gameFacts, waitingByEntry } from "@/lib/chain/lobby-plays";
import { useMyHistory } from "@/lib/chain/useMyHistory";
import { CATALOGUE } from "@/lib/catalogue";
import { fmtGemas } from "@/lib/format";
import { practiceHref } from "@/lib/game-params";
import type { GuideGame } from "@/lib/how-to-play";
import { useQueue } from "./useQueue";

const RESULT_WORD = { won: ["Won", CheckIcon], lost: ["Lost", XIcon], draw: ["Draw", MinusIcon], "no-show": ["No-show", XIcon], refunded: ["Refunded", MinusIcon] } as const;

/** Tilt a tile toward the pointer and move its glare with it (mouse only; still under reduced motion). */
function tilt(e: PointerEvent<HTMLElement>) {
  if (e.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  el.style.setProperty("--ry", `${(x - 0.5) * 7}deg`);
  el.style.setProperty("--rx", `${(0.5 - y) * 6}deg`);
  el.style.setProperty("--gx", `${x * 100}%`);
  el.style.setProperty("--gy", `${y * 100}%`);
}
function untilt(e: PointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  ["--rx", "--ry", "--gx", "--gy"].forEach((p) => el.style.removeProperty(p));
}

/**
 * GAMES: every live Game as an art tile that opens its page (entry, Play now). Phones: two a row (the last of an odd number takes a whole row), the name and how many
 * Players wait. Desktop: two wide tiles a row with each entry and who waits at it, your last result, Practice free and How to play.
 */
export function GameGrid() {
  const queue = useQueue();
  const { auth, snapshot } = useAccount();
  const me = snapshot?.accountKey.toBase58();
  const finished = useMyHistory();
  const facts = useMemo(() => (auth.status === "signed-in" && finished ? gameFacts(finished) : {}), [auth.status, finished]);
  // the guide keeps its Game while it closes, so the sheet doesn't empty mid-animation
  const [how, setHow] = useState<{ game: GuideGame; open: boolean } | null>(null);
  const live = CATALOGUE.filter((g) => g.live);
  const soon = CATALOGUE.filter((g) => !g.live);

  return (
    <section className="games" aria-labelledby="games-h">
      <h2 id="games-h" className="h-section">Games</h2>
      <div className="games-grid">
        {live.map((g, i) => {
          const byEntry = g.game && queue ? waitingByEntry(queue[g.game], ENTRY_SIZES, me) : {};
          const waiting = Object.values(byEntry).reduce((a, n) => a + n, 0);
          const game = g.game;
          const fact = game ? facts[game] : undefined;
          const [word, Icon] = fact ? RESULT_WORD[fact.last] : [null, null];
          const practice = g.practiceHref ?? (g.game ? practiceHref(g.game) : null);
          const guide = g.game ?? g.guide;
          // the last of an odd number of Games takes the whole row
          const wide = i === live.length - 1 && i % 2 === 0;
          return (
            <div key={g.key} className={`game-cell${wide ? " wide" : ""}`}>
              <Link href={g.href ?? `/play/${g.game}`} className="cut cut-frame tile game-tile" onPointerMove={tilt} onPointerLeave={untilt}>
                <Image src={g.tile} alt="" fill sizes={wide ? "(min-width: 1024px) 80vw, 100vw" : "(min-width: 1024px) 45vw, 50vw"} loading={i < 2 ? "eager" : undefined} style={g.focus ? { objectPosition: g.focus } : undefined} />
                <span className="tile-shade" aria-hidden="true" />
                <span className="tile-glare" aria-hidden="true" />
                {waiting > 0 && (
                  <span className="cut cut-chip game-waiting">
                    <Users aria-hidden="true" />
                    {waiting} waiting
                  </span>
                )}
                <span className="game-label">
                  <strong className="game-name">{g.name}</strong>
                  <span className="game-info">
                    {(g.entries ?? ENTRY_SIZES).map((e) => {
                      const n = byEntry[e] ?? 0;
                      return (
                        <span key={e} className={`cut cut-chip tile-entry${n > 0 ? " has" : ""}`} aria-label={`Entry ${fmtGemas(e)}${queue ? `, ${n} waiting` : ""}`}>
                          <GemaMark size={12} />
                          {fmtGemas(e)}
                          {n > 0 && <em>· {n} waiting</em>}
                        </span>
                      );
                    })}
                    {fact && Icon && (
                      <span className="tile-last">
                        <Icon aria-hidden="true" />
                        Last: {word}
                        {fact.best !== null && ` · Best ${fmtGemas(fact.best)}`}
                      </span>
                    )}
                  </span>
                </span>
              </Link>
              {guide && <HowToPlayTab name={g.name} className="game-how" onClick={() => setHow({ game: guide, open: true })} />}
              {practice && (
                <Link href={practice} className="cut cut-chip game-practice">
                  Practice free
                </Link>
              )}
            </div>
          );
        })}
      </div>
      {how && (
        <HowToPlay game={how.game} open={how.open} onClose={() => setHow({ ...how, open: false })} end="game-page" practiceHref={practiceHref(how.game)} />
      )}
      {soon.length > 0 && (
        <div className="soon-strip">
          <b>
            <Clock aria-hidden="true" /> Coming soon
          </b>
          <div className="soon-grid">
            {soon.map((g) => (
              <span key={g.key} className="soon-item" aria-disabled="true">
                <span className="cut soon-thumb" aria-hidden="true">
                  <Image src={g.tile} alt="" fill sizes="36px" />
                </span>
                {g.name}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
