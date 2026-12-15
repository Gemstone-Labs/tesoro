"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PlayerAvatar, PlayerName } from "@/components/account/Player";
import { Button } from "@/components/ui";
import { buildReveal, myAwards, verifiedPrizes, wonWords, type AwardStatus, type RevealAward, type RevealStep } from "@/lib/tournament/reveal";
import { useDrawCheck, type DrawCheck } from "@/lib/tournament/useDrawCheck";
import type { PastTournament } from "@/lib/tournament/view";
import { STATE_WORDS, usd } from "@/lib/tournament/words";

const STEP_MS = 2200;

const SMALL_WORDS: Record<AwardStatus, string> = { paid: "paid", drawn: "being paid", pending: "waiting for a claim", "rolled-over": "rolled into the next Tournament" };

/** Full-screen, read-only replay of a drawn Tournament. It plays only once the browser's own check of the draw passes. */
export function TournamentReveal({ t, me, onClose, onGoToPrize }: { t: PastTournament; me: string | null; onClose: () => void; onGoToPrize: () => void }) {
  const { check, run } = useDrawCheck(t);
  const verified = check.state === "done" && check.ok === true && !!check.drawn;
  const steps = useMemo(() => (verified && check.drawn ? buildReveal(verifiedPrizes(t.prizes, check.drawn), me) : []), [verified, check.drawn, t.prizes, me]);
  // The animation belongs to one verified draw: a new one (a re-check) starts it again from the grand prize.
  const [clock, setClock] = useState<{ of: DrawCheck["drawn"]; ticks: number }>({ of: undefined, ticks: 0 });
  const ticks = clock.of === check.drawn ? clock.ticks : 0;
  const [skipped, setSkipped] = useState(false);
  const [reduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const dialog = useRef<HTMLDivElement>(null);
  // One stage per step, then the end: the viewer's win and the whole draw.
  const end = steps.length + 1;
  const shown = skipped || reduced ? end : Math.min(1 + ticks, end);
  const playing = verified && !reduced && shown < end;

  useEffect(() => {
    void run();
  }, [run]);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setClock({ of: check.drawn, ticks: ticks + 1 }), STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, ticks, check.drawn]);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    dialog.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [onClose]);

  return (
    <div className="tn-reveal" role="dialog" aria-modal="true" aria-label={`The draw of Tournament ${t.n}`} tabIndex={-1} ref={dialog}>
      <RevealView n={t.n} me={me} check={check} steps={steps} shown={shown} onSkip={() => setSkipped(true)} onRetry={run} onClose={onClose} onGoToPrize={onGoToPrize} />
    </div>
  );
}

/**
 * The visuals only: swap this for another design without touching the check or the timing. `steps` are the check's own recomputed
 * prizes. `shown` counts stages: 1 to `steps.length` puts that one step on the screen; past them is the end (also after Skip or with
 * reduced motion), where the viewer's win comes first, then every step, so the whole draw stays readable.
 */
export function RevealView({ n, me, check, steps, shown, onSkip, onRetry, onClose, onGoToPrize }: { n: number; me: string | null; check: DrawCheck; steps: RevealStep[]; shown: number; onSkip: () => void; onRetry: () => void; onClose: () => void; onGoToPrize: () => void }) {
  const done = shown > steps.length;
  const won = wonWords(steps);
  const onScreen = done ? steps : steps.slice(shown - 1, shown);
  return (
    <div className="tn-reveal-body">
      <header className="tn-reveal-head">
        <h2 className="tn-reveal-title">Tournament {n}: the draw</h2>
        <div className="tn-reveal-actions">
          {check.state === "done" && check.ok && !done && <Button size="sm" onClick={onSkip}>Skip</Button>}
          <Button size="sm" onClick={onClose}>Close</Button>
        </div>
      </header>

      {(check.state === "idle" || check.state === "running") && <p className="meta" role="status">Checking the draw before showing it…</p>}
      {check.state === "failed" && (
        <div className="cut cut-card tn-reveal-unavailable" role="alert">
          <b>The reveal isn’t available.</b>
          <p className="meta">{check.error} The prizes and results are still listed on the Tournament page.</p>
          <Button size="sm" onClick={onRetry}>Try again</Button>
        </div>
      )}
      {check.state === "done" && !check.ok && (
        <div className="cut cut-card tn-reveal-unavailable" role="alert">
          <b>The reveal isn’t available: something in this draw doesn’t match.</b>
          <p className="meta">Use “Check the draw” on the Tournament page to see which check failed.</p>
        </div>
      )}

      {check.state === "done" && check.ok && (
        <div className="tn-reveal-steps" aria-live="polite">
          {done && won && <WonStep words={won} total={myAwards(steps).total} me={me} onGoToPrize={onGoToPrize} />}
          {onScreen.map((s) => (s.id === "grand" ? <GrandStep key={s.id} s={s} /> : s.id === "big" ? <BigStep key={s.id} s={s} /> : <SmallStep key={s.id} s={s} />))}
        </div>
      )}
    </div>
  );
}

/** A prize figure on a gold-edged cut card: the words above, the amount in gold. */
function PrizeCard({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="cut cut-frame tn-rv-card">
      <span className="tn-rv-label">{label}</span>
      <b className="tn-rv-fig tnum">{children}</b>
    </div>
  );
}

function Frame({ account }: { account: string | null }) {
  return <span className="cut avatar tn-rv-avatar">{account && <PlayerAvatar account={account} size={280} />}</span>;
}

function Winner({ a }: { a: RevealAward }) {
  if (!a.account) return <>No winner</>;
  return a.mine ? <>You</> : <PlayerName account={a.account} />;
}

const statusWords = (a: RevealAward) => (a.status === "rolled-over" ? STATE_WORDS["rolled-over"] : STATE_WORDS[a.state]);

function GrandStep({ s }: { s: Extract<RevealStep, { id: "grand" }> }) {
  return (
    <section className="tn-reveal-step tn-rv-grand" aria-label="Grand prize">
      {s.awards.map((a) => (
        <Fragment key={a.name}>
          <PrizeCard label="Grand prize">{usd(a.amount)}</PrizeCard>
          <Frame account={a.status === "rolled-over" ? null : a.account} />
          <div className={`cut cut-card tn-rv-name${a.mine ? " me" : ""}`}>
            <Winner a={a} />
          </div>
          <p className="cut cut-card tn-rv-line">{statusWords(a)}</p>
        </Fragment>
      ))}
    </section>
  );
}

function BigStep({ s }: { s: Extract<RevealStep, { id: "big" }> }) {
  const each = s.awards[0].amount;
  const same = s.awards.every((a) => a.amount === each);
  return (
    <section className="tn-reveal-step" aria-label="Big prizes">
      <PrizeCard label="Big prizes">{same ? `${s.awards.length} × ${usd(each)}` : usd(s.awards.reduce((t, a) => t + BigInt(a.amount), 0n))}</PrizeCard>
      <ul className="tn-rv-grid">
        {s.awards.map((a) => (
          <li key={a.name} className={`cut cut-card tn-rv-name ${a.status}${a.mine ? " me" : ""}`}>
            <span className="sr-only">{a.name}: </span>
            {a.status === "rolled-over" ? (
              <span className="tn-rv-rolled">{STATE_WORDS["rolled-over"]}</span>
            ) : (
              <>
                <Winner a={a} />
                {!same && <span className="tn-rv-each tnum">{usd(a.amount)}</span>}
                <span className="tn-rv-state">{statusWords(a)}</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function SmallStep({ s }: { s: Extract<RevealStep, { id: "small" }> }) {
  const parts = (Object.keys(SMALL_WORDS) as AwardStatus[]).filter((k) => s.counts[k] > 0).map((k) => `${s.counts[k].toLocaleString("en-US")} ${SMALL_WORDS[k]}`);
  const allPaid = s.counts.paid === s.count;
  return (
    <section className="cut cut-frame tn-reveal-step tn-rv-card tn-rv-small" aria-label="Prizes">
      <b className="tn-rv-label tn-rv-small-head">
        {s.count.toLocaleString("en-US")} prizes of <span className="tn-rv-fig tnum">{usd(s.size)}</span>
      </b>
      <span>Paid to winners’ wallets</span>
      {!allPaid && <span className="meta">{parts.join(" · ")}</span>}
      {s.mine > 0 && <b>You won {s.mine === 1 ? "one" : s.mine}.</b>}
    </section>
  );
}

function WonStep({ words, total, me, onGoToPrize }: { words: string; total: bigint; me: string | null; onGoToPrize: () => void }) {
  return (
    <section className="tn-reveal-step tn-rv-won" aria-label="Your prize" role="status">
      {me && <Frame account={me} />}
      <PrizeCard label={words}>{usd(total)}</PrizeCard>
      <p className="cut cut-card tn-rv-line">See your results and claims on the Tournament page.</p>
      <Button variant="money" block onClick={onGoToPrize}>Go to my prize</Button>
    </section>
  );
}
