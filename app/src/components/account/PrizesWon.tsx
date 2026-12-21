"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui";
import { useAccount } from "@/lib/account";
import { fmtGemas } from "@/lib/format";
import { useAccountPrizes } from "@/lib/tournament/useAccountPrizes";
import { prizesWon } from "@/lib/tournament/winners";
import { txp, usd } from "@/lib/tournament/words";

/** How many of the latest Tournament's prizes are drawn as stones; the rest are counted. */
const STONES = 2;

/** The Tournament prizes a Player has received, with the Gemas they entered to earn them beside the total. On your own Account, this Tournament's TXP too. */
export function PrizesWon({ address, own, entered }: { address: string; own: boolean; entered: number }) {
  const { prizes, error, retry } = useAccountPrizes(address);
  const { wallet } = useAccount();
  const won = prizes ? prizesWon(prizes) : null;
  const latest = won?.latest ?? null;
  const more = latest ? latest.amounts.length - STONES : 0;

  return (
    <section className="cut cut-card pa-prizes" aria-labelledby="pa-prizes-h" aria-busy={!prizes && !error}>
      <header>
        <div>
          <h2 id="pa-prizes-h" className="pa-title">Prizes won</h2>
          {entered > 0 && <p className="meta">From {fmtGemas(entered)} {entered === 1 ? "Gema" : "Gemas"} entered</p>}
        </div>
        {won ? <b className="pa-prizes-total" data-long={usd(won.total).length > 7 || undefined}>{usd(won.total)}</b> : !error && <span className="skel-line lg" style={{ width: 84, height: 40 }} aria-hidden="true" />}
      </header>
      {error && (
        <div className="mh-state" role="alert">
          <p>Prizes couldn’t be loaded.</p>
          <Button size="sm" onClick={retry}>Try again</Button>
        </div>
      )}
      {won && !latest && won.unclaimed === 0 && <p className="meta">No prize yet.{own && " Every TXP is a chance at each prize in the draw."}</p>}
      {latest && (
        <div className="pa-stones">
          {latest.amounts.slice(0, STONES).map((a, i) => (
            <span key={i} className="cut pa-stone" data-long={usd(a).length > 5 || undefined}>
              <span>{usd(a)}</span>
            </span>
          ))}
          <p className="meta">
            {more > 0 && <>and {more.toLocaleString("en-US")} more<br /></>}
            Tournament {latest.n}
            <br />
            {own ? "Paid to your wallet" : "Paid"}
          </p>
        </div>
      )}
      {won && won.unclaimed > 0 && <p className="meta">{won.unclaimed} big {won.unclaimed === 1 ? "prize" : "prizes"} drawn, not claimed.</p>}
      {own && wallet?.tournament && (
        <Link href="/tournament" className="pa-chance">
          <span>
            Tournament {wallet.tournament.n.toString()}: <b>{txp(wallet.txp)} TXP</b>
          </span>
          <b>Your chance <ChevronRight aria-hidden="true" /></b>
        </Link>
      )}
    </section>
  );
}
