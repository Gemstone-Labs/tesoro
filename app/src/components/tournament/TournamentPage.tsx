"use client";

import Image from "next/image";
import { useCallback, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Busy, Button } from "@/components/ui";
import { useAccount, type AccountView } from "@/lib/account";
import { art } from "@/lib/art";
import { purchaseLine, unreadLine } from "@/lib/wallet/buying";
import { useBuying } from "@/lib/wallet/useBuying";
import { accountKeyOf } from "@/lib/chain/account-key";
import { useDrawCheck } from "@/lib/tournament/useDrawCheck";
import { chances, formatChance } from "@/lib/tournament/odds";
import { useServerNow, useTournament } from "@/lib/tournament/useTournament";
import { waitingInPool, waitingLine, winsCount } from "@/lib/tournament/waiting";
import { ID_CHECK } from "@/lib/tournament/id-check";
import { USDO } from "@/lib/tournament/rules";
import { planOf, type CurrentTournament, type PastPrize, type PastTournament } from "@/lib/tournament/view";
import { myResult, prizeCount, wholeUsd } from "@/lib/tournament/winners";
import { day, left, prizeName, stageLine, txp, usd, when } from "@/lib/tournament/words";
import { TournamentReveal } from "./TournamentReveal";
import { WinnersSheet } from "./WinnersSheet";
import "./tournament.css";

/** The Tournament page (pick A, Dec 21): the prizes first, the Player's chances under them, what the last draw gave, then the prize list. */
export function TournamentPage() {
  const account = useAccount();
  const { auth, snapshot, wallet } = account;
  const me = snapshot?.accountKey.toBase58() ?? (auth.addresses.solana ? accountKeyOf(auth.addresses.solana) : null);
  const { data, error, retry } = useTournament();
  const now = useServerNow(data?.now);

  if (!data || error) {
    return (
      <div className="tn">
        <h1 className="page-title">Tournament</h1>
        {error ? (
          <div className="mh-state" role="alert">
            <p>The Tournament couldn’t be loaded.</p>
            <Button size="sm" onClick={retry}>Try again</Button>
          </div>
        ) : (
          <p className="meta" role="status">Loading the Tournament…</p>
        )}
      </div>
    );
  }

  const c = data.current;
  const myTxp = c && wallet?.tournament && Number(wallet.tournament.n) === c.n ? wallet.txp : null;
  const mine = me ? data.past.flatMap((t) => t.prizes.filter((p) => p.account === me && p.state === "to-claim").map((p) => ({ t, p }))) : [];
  const [last, ...earlier] = data.past;

  return (
    <div className="tn">
      {mine.map(({ t, p }) => (
        <ClaimBanner key={`${t.n}-${p.arg}`} t={t} p={p} />
      ))}
      <div className="tn-cols">
        <div className="tn-col">
          {c ? (
            <Current c={c} now={now ?? data.now} myTxp={myTxp} signedIn={auth.status === "signed-in"} />
          ) : (
            <>
              <h1 className="page-title">Tournament</h1>
              <NoTournament account={account} setUp={data.setUp} />
            </>
          )}
          {last && <Past t={last} me={me} />}
        </div>
        <div className="tn-col">
          {c && <Prizes c={c} now={now ?? data.now} />}
          {c && <HowItWorks c={c} />}
          {earlier.length > 0 && (
            <section className="tn-col" aria-labelledby="tn-earlier-h">
              <h2 id="tn-earlier-h" className="tn-h">Earlier Tournaments</h2>
              {earlier.map((t) => <Past key={t.n} t={t} me={me} />)}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The public view is cached for up to 30 s, so it can lag behind a signed-in Player’s Wallet: for them the Wallet’s answer
 * wins (the one Buy Gemas acts on). Signed out, the public view is all there is.
 */
function NoTournament({ account, setUp }: { account: AccountView; setUp: boolean }) {
  const buying = useBuying(account);
  const signedIn = account.auth.status === "signed-in";
  const settingUp = <p className="meta">This network is still being set up. Tournaments begin once Gemas go on sale.</p>;
  const first = <p className="meta">The first Tournament opens with the first Gemas purchase.</p>;
  if (!signedIn) return setUp ? first : settingUp;
  switch (buying.kind) {
    case "unavailable":
      return setUp ? first : settingUp;
    case "loading":
      return <Busy>Reading your Wallet…</Busy>;
    case "unread":
      return (
        <div className="mh-state" role="alert">
          <p>{unreadLine(buying)}</p>
          <Button size="sm" onClick={() => void account.refresh()}>Try again</Button>
        </div>
      );
    case "not-set-up":
      return settingUp;
    case "open":
      return <p className="meta">Tournament {buying.n.toString()} is open.</p>;
    case "away":
    case "behind":
      return <p className="meta">{purchaseLine(buying)}</p>;
    case "opens-next":
      return buying.ended === null ? first : <p className="meta">{purchaseLine(buying, "The next purchase")}</p>;
  }
}

function ClaimBanner({ t, p }: { t: PastTournament; p: PastPrize }) {
  return (
    <div className="cut cut-card tn-claim" role="status">
      <p>
        <b>You won the {prizeName(p).toLowerCase()} of Tournament {t.n}: {usd(p.amount)}.</b> Claim it{ID_CHECK ? " after a quick ID check," : ""} before {when(t.claimUntil)}.
      </p>
      <Button variant="money" href={`/tournament/claim?n=${t.n}&prize=${p.arg}`}>Claim</Button>
    </div>
  );
}

function Current({ c, now, myTxp, signedIn }: { c: CurrentTournament; now: number; myTxp: bigint | null; signedIn: boolean }) {
  const plan = planOf(c.plan);
  const line = stageLine(c.stage, c, now);
  const odds = myTxp ? chances(myTxp, BigInt(c.totalTxp), plan) : null;
  const running = winsCount(c, now);
  const waiting = waitingInPool(c);
  const figure = waiting !== null && waiting < USDO ? usd(waiting) : wholeUsd(waiting ?? c.promised);
  return (
    <>
      <section className="cut cut-frame tn-hero" aria-label="Prizes this Tournament">
        <div className="tn-hero-top">
          <Image src={art.poolChestCut} alt="" width={176} height={176} priority />
          <h1>Tournament {c.n}</h1>
          <p className="tn-clock">{line.label}{line.at !== null && <> <b className="tnum">{left(line.at - now)}</b></>}</p>
          <b className="tn-fig" style={{ "--n": Math.max(8, figure.length) } as React.CSSProperties}>{figure}</b>
          <span className="tn-hero-in">{waiting !== null ? "waiting in the Pool" : "in prizes"}</span>
          {waiting !== null && <p className="tn-hero-next">{waitingLine(c, now)}</p>}
        </div>
        {odds && (
          <dl className="tn-odds">
            <div>
              <dt>Your chance of a prize</dt>
              <dd>{formatChance(odds.any)}</dd>
            </div>
            <div>
              <dt>Grand prize chance</dt>
              <dd>{formatChance(odds.grand)}</dd>
            </div>
          </dl>
        )}
      </section>
      <div className="tn-play">
        {running && <Button variant="money" size="lg" block href="/play">Play for TXP</Button>}
        {odds ? (
          <p>
            You have <b>{txp(myTxp!)} TXP</b>. Chances are estimates{plan.smallCount > 0 && <>, and most prizes are {usd(plan.smallPrize)}</>}.{running && " A loss adds no TXP."}
          </p>
        ) : (
          <p>{!signedIn ? "Sign in to see your TXP and your estimated chances." : running ? "Win public Matches to earn TXP: the more you have, the better your chances. A loss adds no TXP." : "You have no TXP in this Tournament."}</p>
        )}
      </div>
    </>
  );
}

function Prizes({ c, now }: { c: CurrentTournament; now: number }) {
  const plan = planOf(c.plan);
  const growing = winsCount(c, now) && waitingInPool(c) !== null;
  const claim = ID_CHECK ? "ID check to claim" : "Claim to your wallet";
  const rows = [
    ...(plan.grand > 0n ? [{ name: "Grand prize", note: claim, amount: plan.grand, each: false }] : []),
    ...(plan.bigEach > 0n && plan.bigCount > 0 ? [{ name: `${plan.bigCount} big prizes`, note: claim, amount: plan.bigEach, each: true }] : []),
    ...(plan.smallCount > 0 ? [{ name: prizeCount(plan.smallCount), note: "Paid to your wallet", amount: plan.smallPrize, each: true }] : []),
  ];
  return (
    <section className="cut cut-card tn-card" aria-labelledby="tn-plan-h">
      <h2 id="tn-plan-h" className="tn-h">The prizes</h2>
      {BigInt(c.totalTxp) === 0n && <p className="meta">{growing ? "Prizes grow with every public win, up to what the Pool holds." : "No TXP yet: with none at the end, the whole Pool rolls into the next Tournament."}</p>}
      <ul className="tn-tiers">
        {rows.map((r) => (
          <li key={r.name}>
            <span>
              <b>{r.name}</b>
              <small>{r.note}</small>
            </span>
            <span>
              <b className="tn-gold tnum">{usd(r.amount)}</b>
              {r.each && <small>each</small>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HowItWorks({ c }: { c: CurrentTournament }) {
  const frozen = c.stage !== "running" && c.stage !== "sealed";
  const figures: [string, string][] = [
    ["Pool", usd(c.pool)],
    ...(BigInt(c.rollover) > 0n ? [["Carried in", usd(c.rollover)] as [string, string]] : []),
    ...(BigInt(c.carried) > 0n ? [["Carried forward", usd(c.carried)] as [string, string]] : []),
    ["Everyone’s TXP", txp(c.totalTxp)],
  ];
  return (
    <details className="cut cut-card tn-how">
      <summary>How the draw works <ChevronDown aria-hidden="true" /></summary>
      <p>Everyone’s TXP is laid out on one line. Each prize draws one point on it, and the Player whose TXP covers that point wins.</p>
      <p>{frozen ? "The draw has fixed these prizes." : "Prizes grow with the Pool until the draw."} Anything left over rolls into the next Tournament.</p>
      <dl>
        {figures.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** A drawn Tournament as one row: what the viewer won in it, and every winner behind a sheet. */
function Past({ t, me }: { t: PastTournament; me: string | null }) {
  const check = useDrawCheck(t);
  const [view, setView] = useState<"winners" | "draw" | null>(null);
  const closeDraw = useCallback(() => setView(null), []);
  // The sheet also reports its close when Watch the draw replaces it: the draw must stay open then.
  const closeWinners = useCallback(() => setView((v) => (v === "winners" ? null : v)), []);
  const toWinners = useCallback(() => setView("winners"), []);
  const r = myResult(t.prizes, me);
  const status = !r ? "" : r.toClaim > 0 ? `${prizeCount(r.toClaim)} to claim` : `${prizeCount(r.count)}, ${r.waiting > 0 ? "being paid" : "paid"}`;
  return (
    <>
      <section className={`cut cut-card tn-last${r ? " won" : ""}`} aria-label={`Tournament ${t.n}`}>
        <div>
          <p className="tn-last-head">{r ? <>You won <b className="tn-gold-text">{usd(r.total)}</b></> : `Tournament ${t.n}`}</p>
          <p className="meta">{r ? `Tournament ${t.n} · ${status}` : `${prizeCount(t.prizes.length)} drawn ${day(t.drawnAt)}`}</p>
        </div>
        <Button onClick={toWinners}>All winners<span className="sr-only"> of Tournament {t.n}</span></Button>
      </section>
      <WinnersSheet t={t} me={me} open={view === "winners"} onClose={closeWinners} onWatch={() => setView("draw")} check={check} />
      {view === "draw" && <TournamentReveal t={t} me={me} onClose={closeDraw} onGoToPrize={toWinners} />}
    </>
  );
}
