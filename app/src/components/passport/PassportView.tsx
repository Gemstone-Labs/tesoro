"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { PlayerAvatar, PlayerName } from "@/components/account/Player";
import { EmptyState, Notice } from "@/components/ui";
import { ago } from "@/lib/catalogue";
import { parseAccountKey } from "@/lib/chain/account-key";
import { historyGameName, matchHref, type HistoryGame } from "@/lib/chain/history";
import { fetchPassport } from "@/lib/passport";
import type { Passport } from "@/server/history/reads";
import "./passport.css";

const RESULT_WORDS = { won: "Won", lost: "Lost", draw: "Draw", refunded: "Refunded" } as const;

/** A Player's Passport as anyone may see it: results only. `address` is the Account key from the URL; a wallet address is sent on to the Account it owns. */
export function PassportView({ address }: { address: string }) {
  const parsed = useMemo(() => parseAccountKey(address), [address]);
  const router = useRouter();
  const key = parsed && !parsed.fromWallet ? parsed.key.toBase58() : null;
  const owned = parsed?.fromWallet ? parsed.key.toBase58() : null;
  useEffect(() => {
    if (owned) router.replace(`/passport/${owned}`);
  }, [owned, router]);
  const [loaded, setLoaded] = useState<{ key: string; passport: Passport | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    void fetchPassport(key).then((passport) => live && setLoaded({ key, passport }));
    return () => {
      live = false;
    };
  }, [key]);

  if (!parsed) return <Notice title="Passport not found" body="That address is not an Account key." />;
  if (!key) return <Notice title="Passport" body="Finding the Account of this wallet…" />;
  if (loaded?.key !== key) return <Notice title="Passport" body="Loading…" />;
  if (!loaded.passport) return <Notice title="Passport" body="This Passport couldn’t be loaded. Try again in a moment." />;
  return <Loaded address={key} passport={loaded.passport} />;
}

export function Loaded({ address, passport: p }: { address: string; passport: Passport }) {
  const [now] = useState(() => Date.now());
  return (
    <div className="pp">
      <header className="cut cut-frame pp-hero">
        <PlayerAvatar account={address} size={72} />
        <div>
          <h1 className="page-title"><PlayerName account={address} /></h1>
          <Link className="meta" href={`/account/${address}`}>Account</Link>
        </div>
      </header>
      {p.played + p.refunded === 0 ? (
        <EmptyState title="No Matches yet" body="Completed Matches against another Player show here once they settle. Practice never counts." action={null} />
      ) : (
        <>
          <dl className="cut cut-frame pp-totals">
            <Total label="Played" value={p.played} />
            <Total label="Won" value={p.won} />
            <Total label="Lost" value={p.lost} />
            <Total label="Draw" value={p.draw} />
            <Total label="Refunded" value={p.refunded} />
          </dl>
          <section className="cut cut-frame pp-section" aria-labelledby="pp-ach">
            <h2 id="pp-ach" className="pa-h">Achievements</h2>
            {p.firstWin ? (
              <p className="pa-p">
                <strong>First win</strong> in {historyGameName(p.firstWin.game as HistoryGame)}
                {p.firstWin.opp ? <> against <PlayerName account={p.firstWin.opp} /></> : null}, {ago(p.firstWin.at, now)}.{" "}
                <Link href={matchHref({ id: p.firstWin.id, game: p.firstWin.game as HistoryGame })}>See the Match</Link>
              </p>
            ) : (
              <p className="pa-none">Win a Match against another Player to earn the first-win achievement.</p>
            )}
          </section>
          <section className="cut cut-frame pp-section" aria-labelledby="pp-games">
            <h2 id="pp-games" className="pa-h">By Game</h2>
            <ul className="pp-list">
              {p.games.map((g) => (
                <li key={g.game}>
                  <span>{historyGameName(g.game as HistoryGame)}</span>
                  <span className="meta">{g.won} won · {g.lost} lost{g.draw ? ` · ${g.draw} draw` : ""}{g.refunded ? ` · ${g.refunded} refunded` : ""}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="cut cut-frame pp-section" aria-labelledby="pp-recent">
            <h2 id="pp-recent" className="pa-h">Recent Matches</h2>
            <ul className="pp-list">
              {p.recent.map((r) => (
                <li key={r.id}>
                  <Link href={matchHref({ id: r.id, game: r.game as HistoryGame })}>{RESULT_WORDS[r.result]} · {historyGameName(r.game as HistoryGame)}</Link>
                  <span className="meta">{r.opp ? <>vs <PlayerName account={r.opp} /> · </> : null}{ago(r.at, now)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

function Total({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="meta">{label}</dt>
      <dd className="pp-n">{value}</dd>
    </div>
  );
}
