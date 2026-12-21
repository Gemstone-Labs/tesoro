"use client";

import Image from "next/image";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { thumbOf } from "@/lib/art";
import { amountText, historyGameName, matchHref } from "@/lib/chain/history";
import { ago } from "@/lib/catalogue";
import { fmtGemas } from "@/lib/format";
import type { PlayedRow } from "@/lib/chain/player-account";

const WORD = { won: "Won", lost: "Lost", draw: "Draw", "no-show": "No-show", refunded: "Refunded" } as const;
/** How many Matches the Account page lists before "See all". */
export const RECENT = 3;

/** The latest Matches: Game, result, entry and age, then what came of the entry. "See all" opens the full history. */
export function RecentMatches({ rows, now, allHref, onAll }: { rows: PlayedRow[]; now: number; allHref?: string; onAll?: () => void }) {
  return (
    <section className="cut cut-card pa-recent" aria-labelledby="pa-recent-h">
      <header>
        <h2 id="pa-recent-h" className="pa-title">Recent Matches</h2>
        {(rows.length > RECENT || allHref) &&
          (allHref ? (
            <Link href={allHref} className="pa-all tap-area">
              See all <ChevronRight aria-hidden="true" />
            </Link>
          ) : (
            <button type="button" className="pa-all tap-area" onClick={onAll}>
              See all <ChevronRight aria-hidden="true" />
            </button>
          ))}
      </header>
      {rows.length === 0 ? (
        <p className="pa-none">No finished Matches yet.</p>
      ) : (
        <ul>
          {rows.slice(0, RECENT).map((r) => (
            <li key={r.id}>
              <Link href={matchHref(r)} className="pa-recent-row">
                <Image className="pa-thumb" src={thumbOf(r.game)} alt="" width={44} height={44} />
                <span className="pa-recent-what">
                  <b>{historyGameName(r.game)}</b>
                  <small>{`${WORD[r.result]} · Entry ${fmtGemas(r.entry)} · ${ago(r.at, now).replace(" ago", "")}`}</small>
                </span>
                <b className={`pa-recent-out${r.result === "won" ? " won" : ""}`}>{r.result === "lost" ? "No TXP" : amountText(r)}</b>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
