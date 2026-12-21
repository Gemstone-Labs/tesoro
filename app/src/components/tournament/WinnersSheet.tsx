"use client";

import Image from "next/image";
import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { AccountLink } from "@/components/account/AccountLink";
import { PlayerAvatar, PlayerName } from "@/components/account/Player";
import { Button, Sheet } from "@/components/ui";
import { art } from "@/lib/art";
import { useNameSearch } from "@/lib/identity/store";
import { addressLink, txLink } from "@/lib/tournament/links";
import type { useDrawCheck } from "@/lib/tournament/useDrawCheck";
import type { PastPrize, PastTournament } from "@/lib/tournament/view";
import { prizeCount, winnerLine, winnersOf, type Winner } from "@/lib/tournament/winners";
import { STATE_WORDS, day, prizeName, txp, usd } from "@/lib/tournament/words";

const PAGE = 30;

/** Every winner of a drawn Tournament, one row per Player, with the draw to watch and to check. */
export function WinnersSheet({ t, me, open, onClose, onWatch, check }: { t: PastTournament; me: string | null; open: boolean; onClose: () => void; onWatch: () => void; check: ReturnType<typeof useDrawCheck> }) {
  return (
    <Sheet open={open} onClose={onClose} title={`Tournament ${t.n} winners`} className="tn-sheet">
      <p className="meta">
        {prizeCount(t.prizes.length)} drawn {day(t.drawnAt)} from {txp(t.totalTxp)} TXP.
      </p>
      <div className="tn-sheet-acts">
        <Button onClick={onWatch}>Watch the draw</Button>
        <Button onClick={check.run} disabled={check.check.state === "running"}>{check.check.state === "running" ? "Checking…" : "Check the draw"}</Button>
      </div>
      <DrawCheckResult t={t} check={check.check} />
      <WinnersList prizes={t.prizes} me={me} />
    </Sheet>
  );
}

function DrawCheckResult({ t, check }: { t: PastTournament; check: ReturnType<typeof useDrawCheck>["check"] }) {
  if (check.state === "failed") return <p className="meta" role="alert">{check.error}</p>;
  if (check.state !== "done") return null;
  return (
    <div className={`tn-check-out ${check.ok ? "ok" : "bad"}`} role="status">
      <b>{check.ok ? "The draw checks out." : "Something doesn’t match."}</b>
      <p className="meta">Your browser worked out every prize again, with the same code that drew them, from the draw recorded on chain and the Tournament’s records.</p>
      <ul>
        {check.lines.map((l) => (
          <li key={l.label} className={l.ok ? "ok" : "bad"}>
            <span aria-hidden="true">{l.ok ? "✓" : "✗"}</span> {l.label}
            {l.detail && <small> {l.detail}</small>}
          </li>
        ))}
      </ul>
      <p className="meta">
        Random number <code>{t.randomness}</code>
        {t.oraoRequest && <> (<a href={addressLink(t.oraoRequest)} target="_blank" rel="noreferrer">the answer on chain</a>)</>}.
      </p>
    </div>
  );
}

export function WinnersList({ prizes, me }: { prizes: PastPrize[]; me: string | null }) {
  const winners = useMemo(() => winnersOf(prizes, me), [prizes, me]);
  const keys = useMemo(() => winners.flatMap((w) => (w.account ? [w.account] : [])), [winners]);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const found = useNameSearch(keys, query);
  const list = found ? winners.filter((w) => w.account && found.has(w.account)) : winners;

  return (
    <>
      {keys.length > 5 && (
        <span className="cut cut-chip ctl">
          <input className="input" type="search" aria-label="Find a Player" placeholder="Find a Player by name or key" value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} />
        </span>
      )}
      {list.length === 0 && <p className="meta" role="status">No winner by that name or key.</p>}
      <ul className="tn-winners">
        {list.slice(0, shown).map((w) => (
          <li key={w.account ?? "none"}>
            <WinnerRow w={w} mine={w.account !== null && w.account === me} />
          </li>
        ))}
      </ul>
      {list.length > shown && <Button onClick={() => setShown((n) => n + PAGE)}>Show more</Button>}
    </>
  );
}

/** A Player's row; opened, it lists each prize with its drawn point and the transaction that paid it. */
function WinnerRow({ w, mine }: { w: Winner; mine: boolean }) {
  const [all, setAll] = useState(false);
  const prizes = all ? w.prizes : w.prizes.slice(0, PAGE);
  return (
    <details className={mine ? "me" : undefined}>
      <summary>
        <span className="cut cut-btn avatar tn-winner-av">
          {w.account ? <PlayerAvatar account={w.account} size={44} /> : <Image src={art.poolChestCut} alt="" width={44} height={44} />}
        </span>
        <span className="tn-winner-who">
          <b>{mine ? "You" : w.account ? <PlayerName account={w.account} /> : "No winner"}</b>
          <small>{winnerLine(w.prizes)}</small>
        </span>
        <b className="tn-gold tnum">{usd(w.total)}</b>
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="tn-winner-more">
        <ul>
          {prizes.map((p) => (
            <li key={p.number}>
              <span>
                {prizeName(p)}
                {p.point && <small>Drawn point {txp(p.point)}</small>}
              </span>
              <span>
                <b className="tnum">{usd(p.amount)}</b>
                {p.signature ? (
                  <a href={txLink(p.signature)} target="_blank" rel="noreferrer" className="tap-area">{STATE_WORDS[p.state]}</a>
                ) : (
                  <small>{STATE_WORDS[p.state]}</small>
                )}
              </span>
            </li>
          ))}
        </ul>
        {w.prizes.length > prizes.length && <Button size="sm" onClick={() => setAll(true)}>Show all {prizeCount(w.prizes.length)}</Button>}
        {w.account && <AccountLink account={w.account} className="tn-winner-link">View Account</AccountLink>}
      </div>
    </details>
  );
}
