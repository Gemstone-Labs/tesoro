"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PlayerName } from "@/components/account/Player";
import { Button } from "@/components/ui";
import { buildReveal, myAwards, verifiedPrizes, type AwardStatus, type RevealAward, type RevealStep } from "@/lib/tournament/reveal";
import { useDrawCheck, type DrawCheck } from "@/lib/tournament/useDrawCheck";
import type { PastTournament } from "@/lib/tournament/view";
import { STATE_WORDS, usd } from "@/lib/tournament/words";

const STEP_MS = 2200;

const SMALL_WORDS: Record<AwardStatus, string> = { paid: "paid", drawn: "being paid", pending: "waiting for a claim", "rolled-over": "rolled into the next Tournament" };

/** Full-screen, read-only replay of a drawn Tournament. It plays only once the browser's own check of the draw passes. */
export function TournamentReveal({ t, me, onClose }: { t: PastTournament; me: string | null; onClose: () => void }) {
  const { check, run } = useDrawCheck(t);
  const verified = check.state === "done" && check.ok === true && !!check.drawn;
  const steps = useMemo(() => (verified && check.drawn ? buildReveal(verifiedPrizes(t.prizes, check.drawn), me) : []), [verified, check.drawn, t.prizes, me]);
  // The animation belongs to one verified draw: a new one (a re-check) starts it again from the grand prize.
  const [clock, setClock] = useState<{ of: DrawCheck["drawn"]; ticks: number }>({ of: undefined, ticks: 0 });
  const ticks = clock.of === check.drawn ? clock.ticks : 0;
  const [skipped, setSkipped] = useState(false);
  const [reduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const dialog = useRef<HTMLDivElement>(null);
  const shown = skipped || reduced ? steps.length : Math.min(1 + ticks, steps.length);
  const playing = verified && !reduced && shown < steps.length;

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
      <RevealView n={t.n} check={check} steps={steps} shown={shown} onSkip={() => setSkipped(true)} onRetry={run} onClose={onClose} />
    </div>
  );
}

/** The visuals only: swap this for the picked design without touching the check or the timing. `steps` are the check's own recomputed prizes. */
export function RevealView({ n, check, steps, shown, onSkip, onRetry, onClose }: { n: number; check: DrawCheck; steps: RevealStep[]; shown: number; onSkip: () => void; onRetry: () => void; onClose: () => void }) {
  const done = shown >= steps.length;
  const mine = myAwards(steps);
  return (
    <div className="tn-reveal-body">
      <header className="tn-reveal-head">
        <h2 className="tn-h2">Tournament {n}: the draw</h2>
        <div className="tn-reveal-actions">
          {check.state === "done" && check.ok && !done && <Button size="sm" onClick={onSkip}>Skip</Button>}
          <Button size="sm" onClick={onClose}>Close</Button>
        </div>
      </header>

      {(check.state === "idle" || check.state === "running") && <p className="meta" role="status">Checking the draw before showing it…</p>}
      {check.state === "failed" && (
        <div className="tn-reveal-unavailable" role="alert">
          <b>The reveal isn’t available.</b>
          <p className="meta">{check.error} The prizes and results are still listed on the Tournament page.</p>
          <Button size="sm" onClick={onRetry}>Try again</Button>
        </div>
      )}
      {check.state === "done" && !check.ok && (
        <div className="tn-reveal-unavailable" role="alert">
          <b>The reveal isn’t available: something in this draw doesn’t match.</b>
          <p className="meta">Use “Check the draw” on the Tournament page to see which check failed.</p>
        </div>
      )}

      {check.state === "done" && check.ok && (
        <div className="tn-reveal-steps" aria-live="polite">
          {steps.slice(0, shown).map((s) => (s.id === "small" ? <SmallStep key={s.id} s={s} /> : <AwardsStep key={s.id} s={s} />))}
          {done && mine.count > 0 && (
            <p className="cut cut-card tn-reveal-won" role="status">
              <b>You won {mine.count === 1 ? "a prize" : `${mine.count} prizes`}: {usd(mine.total)}.</b> See your results and claims on the Tournament page.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function AwardsStep({ s }: { s: Extract<RevealStep, { id: "grand" | "big" }> }) {
  return (
    <section className="tn-reveal-step" aria-label={s.id === "grand" ? "Grand prize" : "Big prizes"}>
      {s.awards.map((a) => (
        <Award key={a.name} a={a} />
      ))}
    </section>
  );
}

function Award({ a }: { a: RevealAward }) {
  return (
    <div className={`cut cut-card tn-reveal-award ${a.status}${a.mine ? " me" : ""}`}>
      <span className="tn-label">{a.name}</span>
      <b className="tn-fig tnum">{usd(a.amount)}</b>
      <span className="tn-reveal-winner">{a.account ? a.mine ? <b>You</b> : <PlayerName account={a.account} /> : "No winner"}</span>
      <span className="meta">{a.status === "rolled-over" ? STATE_WORDS["rolled-over"] : `Drawn · ${STATE_WORDS[a.state]}`}</span>
    </div>
  );
}

function SmallStep({ s }: { s: Extract<RevealStep, { id: "small" }> }) {
  const parts = (Object.keys(SMALL_WORDS) as AwardStatus[]).filter((k) => s.counts[k] > 0).map((k) => `${s.counts[k].toLocaleString("en-US")} ${SMALL_WORDS[k]}`);
  return (
    <section className="cut cut-card tn-reveal-step tn-reveal-small" aria-label="Prizes">
      <b className="tn-fig tnum">{s.count.toLocaleString("en-US")} prizes of {usd(s.size)}</b>
      <span className="meta">{parts.join(" · ")}</span>
      {s.mine > 0 && <b>You won {s.mine === 1 ? "one" : s.mine}.</b>}
    </section>
  );
}
