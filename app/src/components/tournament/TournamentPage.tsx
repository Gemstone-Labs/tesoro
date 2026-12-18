"use client";

import { useEffect, useRef, useState } from "react";
import { AccountLink } from "@/components/account/AccountLink";
import { Busy, Button } from "@/components/ui";
import { useAccount, type AccountView } from "@/lib/account";
import { purchaseLine, unreadLine } from "@/lib/wallet/buying";
import { useBuying } from "@/lib/wallet/useBuying";
import { accountKeyOf } from "@/lib/chain/account-key";
import { useDrawCheck } from "@/lib/tournament/useDrawCheck";
import { chances, formatChance } from "@/lib/tournament/odds";
import { useServerNow, useTournament } from "@/lib/tournament/useTournament";
import { ID_CHECK } from "@/lib/tournament/id-check";
import { planOf, type CurrentTournament, type PastPrize, type PastTournament } from "@/lib/tournament/view";
import { addressLink, txLink } from "@/lib/tournament/links";
import { STATE_WORDS, left, prizeName, short, stageLine, txp, usd, when, day } from "@/lib/tournament/words";
import { TournamentReveal } from "./TournamentReveal";
import "./tournament.css";

const SMALL_PAGE = 50;

/** The Tournament page: this Tournament's prizes, the Player's TXP and odds, and every past draw with "check the draw". */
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

  return (
    <div className="tn">
      <h1 className="page-title">{c ? `Tournament ${c.n}` : "Tournament"}</h1>
      {mine.map(({ t, p }) => (
        <ClaimBanner key={`${t.n}-${p.arg}`} t={t} p={p} />
      ))}
      {c ? <Current c={c} now={now ?? data.now} myTxp={myTxp} signedIn={auth.status === "signed-in"} /> : <NoTournament account={account} setUp={data.setUp} />}
      <section className="tn-past" aria-labelledby="tn-past-h">
        <h2 id="tn-past-h" className="tn-h2">Past Tournaments</h2>
        {data.past.length === 0 ? <p className="meta">No Tournament has been drawn yet.</p> : data.past.map((t, i) => <Past key={t.n} t={t} me={me} open={i === 0} />)}
      </section>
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
  const odds = myTxp !== null ? chances(myTxp, BigInt(c.totalTxp), plan) : null;
  const frozen = c.stage !== "running" && c.stage !== "sealed";
  return (
    <>
      <section className="cut cut-card tn-band" aria-label="Prizes this Tournament">
        <div className="tn-band-main">
          <span className="tn-label">Prizes this Tournament</span>
          <b className="tn-fig tnum">{usd(c.promised)}</b>
          <span className="tn-sub">
            Pool <b className="tnum">{usd(c.pool)}</b>
            {BigInt(c.rollover) > 0n && <> · carried in <b className="tnum">{usd(c.rollover)}</b></>}
            {BigInt(c.carried) > 0n && <> · carried forward <b className="tnum">{usd(c.carried)}</b></>}
          </span>
        </div>
        <div className="tn-band-clock">
          <span className="tn-label">{line.label}</span>
          {line.at !== null && <b className="tnum">{left(line.at - now)}</b>}
        </div>
      </section>

      <div className="tn-grid">
        <section className="cut cut-card tn-plan" aria-labelledby="tn-plan-h">
          <h2 id="tn-plan-h" className="tn-h2">The prizes</h2>
          <ul>
            {plan.grand > 0n && <PlanRow count={1} name="Grand prize" amount={plan.grand} note={ID_CHECK ? "ID check to claim" : "claim to your wallet"} />}
            {plan.bigEach > 0n && plan.bigCount > 0 && <PlanRow count={plan.bigCount} name="Big prizes" amount={plan.bigEach} note={ID_CHECK ? "ID check to claim" : "claim to your wallet"} />}
            {plan.smallCount > 0 && <PlanRow count={plan.smallCount} name="Prizes" amount={plan.smallPrize} note="paid to your wallet" />}
          </ul>
          {BigInt(c.totalTxp) === 0n ? (
            <p className="meta">No TXP yet: with none at the end, the whole Pool rolls into the next Tournament.</p>
          ) : (
            <p className="meta">
              {frozen ? "Fixed by the draw." : "These grow with the Pool until the draw."} Anything left over rolls into the next Tournament. Each prize draws one point on the line of everyone’s TXP; the stretch that holds it wins.
            </p>
          )}
        </section>

        <section className="cut cut-card tn-you" aria-labelledby="tn-you-h">
          <h2 id="tn-you-h" className="tn-h2">Your TXP</h2>
          <dl className="tn-stats">
            <div>
              <dt>Yours</dt>
              <dd className="tnum">{myTxp === null ? "—" : txp(myTxp)}</dd>
            </div>
            <div>
              <dt>Everyone’s</dt>
              <dd className="tnum">{txp(c.totalTxp)}</dd>
            </div>
          </dl>
          {odds ? (
            <>
              <dl className="tn-stats">
                <div>
                  <dt>Chance of any prize</dt>
                  <dd className="tnum">{formatChance(odds.any)}</dd>
                </div>
                <div>
                  <dt>Chance of the grand prize</dt>
                  <dd className="tnum">{formatChance(odds.grand)}</dd>
                </div>
              </dl>
              <p className="meta">Estimates: the Pool and everyone’s TXP keep moving until the draw.</p>
            </>
          ) : (
            <p className="meta">{signedIn ? "Win public Matches to earn TXP: the more TXP you have, the better your chances in the draw." : "Sign in to see your TXP and your estimated chances."}</p>
          )}
        </section>
      </div>
    </>
  );
}

function PlanRow({ count, name, amount, note }: { count: number; name: string; amount: bigint; note: string }) {
  return (
    <li>
      <span className="tn-plan-count tnum">{count.toLocaleString("en-US")} ×</span>
      <span className="tn-plan-name">
        {name}
        <small>{note}</small>
      </span>
      <b className="tnum">{usd(amount)}</b>
    </li>
  );
}

function Past({ t, me, open }: { t: PastTournament; me: string | null; open: boolean }) {
  const { check, run } = useDrawCheck(t);
  const [watching, setWatching] = useState(false);
  const [page, setPage] = useState(0);
  const big = t.prizes.filter((p) => p.kind !== "small");
  const small = t.prizes.filter((p) => p.kind === "small");
  const pages = Math.max(1, Math.ceil(small.length / SMALL_PAGE));
  const myWins = me ? t.prizes.filter((p) => p.account === me).length : 0;
  const box = useRef<HTMLDetailsElement>(null);
  const [seek, setSeek] = useState(0);

  // "Go to my prize" from the reveal: open this Tournament on the page holding the Player's first prize and bring its row into view.
  const goToPrize = () => {
    setWatching(false);
    const firstSmall = small.findIndex((p) => p.account === me);
    if (!big.some((p) => p.account === me) && firstSmall >= 0) setPage(Math.floor(firstSmall / SMALL_PAGE));
    if (box.current) box.current.open = true;
    setSeek((n) => n + 1);
  };
  useEffect(() => {
    if (seek > 0) box.current?.querySelector("tr.me")?.scrollIntoView({ block: "center" });
  }, [seek]);

  return (
    <details className="cut cut-card tn-past-one" open={open} ref={box}>
      <summary>
        <span className="tn-past-title">Tournament {t.n}</span>
        <span className="meta">
          {txp(t.totalTxp)} TXP · drawn {day(t.drawnAt)}
          {myWins > 0 && <> · <b>you won {myWins === 1 ? "a prize" : `${myWins} prizes`}</b></>}
        </span>
      </summary>

      <div className="tn-check">
        <Button size="sm" onClick={run} disabled={check.state === "running"}>
          {check.state === "running" ? "Checking…" : "Check the draw"}
        </Button>
        <Button size="sm" onClick={() => setWatching(true)}>Watch the draw</Button>
        <span className="meta">Recomputes every prize in your browser, with the same code that drew them, from the draw recorded on chain and the Tournament’s records.</span>
        {check.state === "done" && (
          <div className={`tn-check-out ${check.ok ? "ok" : "bad"}`} role="status">
            <b>{check.ok ? "The draw checks out." : "Something doesn’t match."}</b>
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
        )}
        {check.state === "failed" && <p className="meta" role="alert">{check.error}</p>}
      </div>

      {watching && <TournamentReveal t={t} me={me} onClose={() => setWatching(false)} onGoToPrize={goToPrize} />}
      <PrizeTable prizes={big} me={me} />
      {small.length > 0 && (
        <>
          <h3 className="tn-h3">{small.length.toLocaleString("en-US")} prizes of {usd(small[0].amount)}</h3>
          <PrizeTable prizes={small.slice(page * SMALL_PAGE, (page + 1) * SMALL_PAGE)} me={me} />
          {pages > 1 && (
            <div className="tn-pager">
              <span className="meta">
                {page * SMALL_PAGE + 1}–{Math.min(small.length, (page + 1) * SMALL_PAGE)} of {small.length.toLocaleString("en-US")}
              </span>
              <Button size="sm" onClick={() => setPage((x) => x - 1)} disabled={page === 0}>Previous</Button>
              <Button size="sm" onClick={() => setPage((x) => x + 1)} disabled={page + 1 >= pages}>Next</Button>
            </div>
          )}
        </>
      )}
    </details>
  );
}

function PrizeTable({ prizes, me }: { prizes: PastPrize[]; me: string | null }) {
  return (
    <div className="tn-table-wrap">
      <table className="tn-table">
        <thead>
          <tr>
            <th>Prize</th>
            <th className="num">Amount</th>
            <th className="num">Drawn point</th>
            <th>Winner</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {prizes.map((p) => (
            <tr key={p.number} className={p.account && p.account === me ? "me" : undefined}>
              <td>{prizeName(p)}</td>
              <td className="num tnum">{usd(p.amount)}</td>
              <td className="num tnum">{p.point ? txp(p.point) : "—"}</td>
              <td>{p.account ? <AccountLink account={p.account} className="tap-area">{p.account === me ? "You" : short(p.account)}</AccountLink> : "—"}</td>
              <td>
                {p.signature ? (
                  <a href={txLink(p.signature)} target="_blank" rel="noreferrer" className="tap-area">
                    {STATE_WORDS[p.state]}
                  </a>
                ) : (
                  STATE_WORDS[p.state]
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
