import { Plus } from "lucide-react";
import { art } from "@/lib/art";
import { isHiddenGame } from "@/lib/games";
import { OUTBOUND } from "@/lib/landing/config";
import { ArriveFlow } from "./ArriveFlow";
import { BRAND } from "@/lib/brand";

const CATALOGUE = ([
  { src: art.blockPuzzleTile, name: "Block Burst", live: true },
  { src: art.holdemTile, name: "Buckshot Hold’em", live: true },
  { src: art.tradingDuelTile, name: "Trading Duel", live: true },
  { src: art.vanguardTile, name: "Vanguard", live: true },
  { src: art.comingSoon["word-duel"], name: "Word Duel" },
] as { src: string; name: string; live?: boolean }[]).filter((g) => g.name !== "Vanguard" || !isHiddenGame("vanguard"));

export function Studios() {
  return (
    <section id="studios" className="lp-section lp-studios" aria-labelledby="studios-title">
      <div className="lp-wrap">
        <header className="lp-studios-head">
          <h2 id="studios-title" className="lp-h2" data-reveal>
            Built for studios
          </h2>
          <p className="lp-lede lp-measure" data-reveal>
            Bring a skill game. {BRAND.name} brings Players who already hold Gemas, and the settlement on chain.
          </p>
        </header>
        <div className="lp-bento">
          <article className="lp-tile lp-tile-list cut cut-frame" data-reveal>
            <h3 className="lp-h3">Apply to list your game for free.</h3>
            <ul className="lp-catalogue" aria-label={`Games on ${BRAND.name}`}>
              {CATALOGUE.map((g) => (
                <li key={g.name} className={`cut cut-card${g.live ? "" : " soon"}`}>
                  <picture>
                    <img src={g.src} alt="" width={768} height={768} loading="lazy" />
                  </picture>
                  <span className={`lp-status${g.live ? " live" : ""}`}>{g.live ? "Live" : "Soon"}</span>
                  <span>{g.name}</span>
                </li>
              ))}
              <li className="lp-slot cut cut-card">
                <a href={`${OUTBOUND.docs}/developers/list`}>
                  <Plus aria-hidden />
                  <span>Your game</span>
                  <small>Free to apply</small>
                </a>
              </li>
            </ul>
          </article>
          <article className="lp-tile lp-tile-fee cut cut-frame" data-reveal>
            <h3 className="lp-h3">Let players choose how to compete.</h3>
            <p className="lp-body">Public wins earn TXP for the Tournament draw. Private Challenges pay both entries to the winner.</p>
          </article>
          <article className="lp-tile lp-tile-players cut cut-frame" data-reveal>
            <h3 className="lp-h3">Players arrive with Gemas already in hand.</h3>
            <p className="lp-body">No deposit flow to build: they pick an entry and play.</p>
            <ArriveFlow />
          </article>
        </div>
        {OUTBOUND.x && (
          <div className="lp-studios-foot" data-reveal>
            <a className="btn neutral cut cut-btn" href={OUTBOUND.x} rel="noopener">
              Talk to us →
            </a>
          </div>
        )}
      </div>
    </section>
  );
}
