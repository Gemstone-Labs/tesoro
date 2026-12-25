"use client";

import { useState } from "react";
import { Busy, Button, Sheet } from "@/components/ui";
import { useAccount } from "@/lib/account";
import { walletError } from "@/lib/wallet/errors";
import { cashOutPlan, fmtPct, fmtUsd6, parseUsdo, usdoField, type CashOutPlan } from "@/lib/wallet/plan";
import { cashOut } from "@/lib/wallet/send";
import { UNAVAILABLE, UNREAD, WALLET_NOT_CREATED } from "@/lib/wallet/buying";
import { useLastMove } from "./useLastMove";
import "./wallet.css";

/** "earlier": the last cash-out, from another sheet, tab or visit, has no outcome yet. */
export type CashOutStep = "form" | "earlier" | "working" | "done" | "error";

export interface CashOutViewProps {
  step: CashOutStep;
  amountText: string;
  onAmountText: (text: string) => void;
  onAll: () => void;
  /** USDO the Player has, base units. */
  usdo: bigint;
  /** The Cash-out Fee in basis points. */
  feeBps: number;
  plan: CashOutPlan;
  error: string | null;
  /** USDC received (the done step), base units. */
  received: bigint;
  /** The done step is about the last cash-out, not one made in this sheet. */
  earlier?: boolean;
  canSign: boolean;
  /** The Wallet read behind `usdo`: while it loads or after it failed, no balance is shown. */
  read: "ok" | "loading" | "unread" | "no-wallet" | "unavailable";
  /** Read the Wallet again, after a failed read. */
  onReload: () => void;
  onSubmit: () => void;
  onRetry: () => void;
  onClose: () => void;
}

/** The Cash out sheet's body: how much USDO, the Cash-out Fee and the USDC that arrives. */
export function CashOutView(p: CashOutViewProps) {
  const { plan } = p;
  if (p.step === "working" || p.step === "earlier") {
    return (
      <div className="pw-done" role="status">
        <p>{p.step === "earlier" ? "Your last cash-out is still going through…" : "Cashing out…"}</p>
        <p className="pw-fine">Keep this open until it finishes.</p>
      </div>
    );
  }
  if (p.step === "done") {
    return (
      <div className="pw-done">
        <b>{fmtUsd6(p.received)}</b>
        {p.earlier && <p>Your last cash-out went through.</p>}
        <p>USDC is in your wallet.</p>
        <Button block variant="money" onClick={p.onClose}>Done</Button>
      </div>
    );
  }
  if (p.step === "error") {
    return (
      <div className="pw-sheet">
        <p className="pw-problem" role="alert">{p.error ?? "That didn’t go through. Try again in a moment."}</p>
        <Button block variant="money" onClick={p.onRetry}>Try again</Button>
        <Button block onClick={p.onClose}>Close</Button>
      </div>
    );
  }
  if (p.read !== "ok") {
    return (
      <div className="pw-sheet">
        {p.read === "loading" && <Busy>Reading your Wallet…</Busy>}
        {p.read === "unavailable" && <p className="pw-problem" role="status">{UNAVAILABLE}</p>}
        {(p.read === "unread" || p.read === "no-wallet") && (
          <div className="pw-state" role="alert">
            <p>{p.read === "no-wallet" ? WALLET_NOT_CREATED : UNREAD}</p>
            <Button size="sm" onClick={p.onReload}>Try again</Button>
          </div>
        )}
        <Button variant="money" size="lg" block disabled>Cash out</Button>
      </div>
    );
  }
  const problem = plan.problem;
  return (
    <form className="pw-sheet" onSubmit={(e) => { e.preventDefault(); if (!problem && p.canSign) p.onSubmit(); }}>
      <div className="pw-panel cut">
        <div className="pw-panel-head"><span className="label">How much cash</span><span className="meta">{fmtUsd6(p.usdo)} available</span></div>
        <label className="pw-fig">
          <span className="pw-cur">$</span>
          <input inputMode="decimal" aria-label="Dollars to cash out" value={p.amountText} onChange={(e) => p.onAmountText(e.target.value.replace(/[^\d.]/g, "").slice(0, 16))} />
        </label>
        <div className="pw-quick">
          <button type="button" className="cut" aria-pressed={parseUsdo(p.amountText) === p.usdo} onClick={p.onAll}>All</button>
        </div>
      </div>
      {plan.quote && (
        <dl className="pw-lines">
          <div><dt>Cash-out Fee {fmtPct(p.feeBps)}</dt><dd>{fmtUsd6(plan.quote.fee)}</dd></div>
          <div className="get"><dt>You receive</dt><dd>{fmtUsd6(plan.quote.received)} USDC</dd></div>
        </dl>
      )}
      {problem?.kind === "under-minimum" && <p className="pw-problem">You can cash out $1.00 or more.</p>}
      {problem?.kind === "short" && <p className="pw-problem" role="alert">You have {fmtUsd6(problem.have)}.</p>}
      <Button type="submit" variant="money" size="lg" block disabled={problem !== null || !p.canSign}>
        {plan.quote && !problem ? `Cash out ${fmtUsd6(plan.quote.received)} USDC` : "Cash out"}
      </Button>
    </form>
  );
}

export function CashOutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Cash out" className="pw-cash">
      {open && <CashOutForm onClose={onClose} />}
    </Sheet>
  );
}

function CashOutForm({ onClose }: { onClose: () => void }) {
  const { wallet, auth, readFailed, refresh } = useAccount();
  const usdo = wallet?.usdo ?? 0n;
  const [step, setStep] = useState<CashOutStep>("form");
  const [amountText, setAmountText] = useState(() => usdoField(usdo));
  const [error, setError] = useState<string | null>(null);
  const [received, setReceived] = useState(0n);
  const [earlier, setEarlier] = useState(false);
  const config = wallet?.config ?? null;
  const plan = config ? cashOutPlan(config, parseUsdo(amountText) ?? 0n, usdo) : { amount: 0n, quote: null, problem: { kind: "under-minimum" as const }, minReceived: 0n };

  const lastCashOut = useLastMove("cash-out", auth.addresses.solana, (last) => {
    if (last.step === "done") setReceived(last.amount);
    if (last.step === "error") setError(last.error);
    setEarlier(true);
    setStep(last.step);
  }, refresh);

  const submit = async () => {
    if (!auth.signer || !config || plan.problem || !plan.quote || (await lastCashOut.check())) return;
    setEarlier(false);
    setStep("working");
    setError(null);
    try {
      await cashOut(auth.signer, auth.getAccessToken, config, plan, lastCashOut.warned.current);
      setReceived(plan.quote.received);
      setStep("done");
      await refresh();
    } catch (e) {
      setError(walletError(e));
      setStep("error");
      await refresh();
    }
  };

  return (
    <CashOutView
      step={step}
      amountText={amountText}
      onAmountText={setAmountText}
      onAll={() => setAmountText(usdoField(usdo))}
      usdo={usdo}
      feeBps={config?.cashoutFeeBps ?? 0}
      plan={plan}
      error={error}
      received={received}
      earlier={earlier}
      canSign={Boolean(auth.signer && config)}
      read={auth.status === "unconfigured" ? "unavailable" : auth.retryWallet ? "no-wallet" : readFailed ? "unread" : wallet ? "ok" : "loading"}
      onReload={() => void refresh()}
      onSubmit={() => void submit()}
      onRetry={() => setStep("form")}
      onClose={onClose}
    />
  );
}
