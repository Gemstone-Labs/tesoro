"use client";

import { useMemo, useState } from "react";
import { AgeConfirm, type AgeConfirmProps } from "@/components/match/AgeConfirm";
import { useAgeQuestion } from "@/components/match/useAgeQuestion";
import { Busy, Button, GemaMark, Sheet } from "@/components/ui";
import { useAccount } from "@/lib/account";
import { backLink } from "@/lib/deposit/back-link";
import type { DepositIntent } from "@/lib/deposit/bus";
import type { PayWith } from "@/lib/chain/core/ix";
import { PurchasesClosedError } from "@/lib/chain/purchases-closed";
import { walletError } from "@/lib/wallet/errors";
import { buyPlan, fmtGemasBase, fmtPct, fmtUsd6, parseGemaCount, type BuyPlan } from "@/lib/wallet/plan";
import { buyGemas } from "@/lib/wallet/send";
import { FREE_TEST_USDC } from "@/lib/wallet/test-usdc";
import { usePurchasesPaused } from "@/lib/wallet/usePurchasesPaused";
import { buyingFor, canBuy, NOT_SENT, NOT_SET_UP, purchaseLine, sameBuying, UNAVAILABLE, unreadLine, whilePaused, type Buying } from "@/lib/wallet/buying";
import { nowSecs, useNowSecs } from "@/lib/chain/useNowSecs";
import { useLastMove } from "./useLastMove";
import "./wallet.css";
import { GEMA } from "@/lib/chain/core/money";

/** "earlier": the last purchase, from another sheet, tab or visit, has no outcome yet. */
export type BuyStep = "form" | "earlier" | "working" | "done" | "error";

const QUICK = [10, 20, 50];

export interface BuyViewProps {
  step: BuyStep;
  gemasText: string;
  onGemasText: (text: string) => void;
  payWith: PayWith;
  onPayWith: (coin: PayWith) => void;
  /** USDO is offered only to a Player who has some. */
  hasUsdo: boolean;
  plan: BuyPlan;
  error: string | null;
  /** Whole Gemas just bought (the done step). */
  bought: bigint;
  /** The done step is about the last purchase, not one made in this sheet. */
  earlier?: boolean;
  canSign: boolean;
  /** Whether Gemas can be bought now, as the Wallet and the Tournament page say it. */
  buying: Buying;
  /** What a purchase would do changed between showing it and pressing Buy: `buying` is the new answer, not yet sent. */
  changed?: boolean;
  /** Buying was stopped between the last press and its send: nothing was sent. */
  stopped?: boolean;
  back: { href: string; label: string } | null;
  /** The 18+ question, in place of the form while the purchase waits for it. */
  age?: AgeConfirmProps | null;
  onSubmit: () => void;
  onRetry: () => void;
  /** Read the Wallet again, after a failed read. */
  onReload: () => void;
  onClose: () => void;
}

const COIN = { usdc: "USDC", usdo: "Cash" } as const;

/** The Buy Gemas sheet's body: the amount, the Purchase Fee, where the money goes, and what the Player gets. */
export function BuyGemasView(p: BuyViewProps) {
  const { plan } = p;
  if (p.step === "working" || p.step === "earlier") {
    return (
      <div className="pw-done" role="status">
        <GemaMark size={48} glint />
        <p>{p.step === "earlier" ? "Your last purchase is still going through…" : "Buying your Gemas…"}</p>
        <p className="pw-fine">Keep this open until it finishes.</p>
      </div>
    );
  }
  if (p.step === "done") {
    return (
      <div className="pw-done">
        <GemaMark size={48} glint />
        <b>+{p.bought.toString()} {p.bought === 1n ? "Gema" : "Gemas"}</b>
        {p.earlier && <p>Your last purchase went through.</p>}
        <p>Your Gemas are ready to play.</p>
        {p.back ? <Button variant="money" block href={p.back.href} onClick={p.onClose}>{p.back.label}</Button> : null}
        <Button block variant={p.back ? "neutral" : "money"} onClick={p.onClose}>Done</Button>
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
  if (p.age) return <AgeConfirm {...p.age} />;
  if (!canBuy(p.buying)) {
    return (
      <div className="pw-sheet">
        {p.buying.kind === "not-set-up" && <p className="pw-problem" role="status">{NOT_SET_UP}</p>}
        {p.buying.kind === "unavailable" && <p className="pw-problem" role="status">{UNAVAILABLE}</p>}
        {(p.buying.kind === "behind" || p.buying.kind === "away") && <p className="pw-problem" role="status">{purchaseLine(p.buying)}</p>}
        {p.buying.kind === "paused" && <p className="pw-calm" role="status">{p.stopped && `${NOT_SENT} `}{purchaseLine(p.buying)}</p>}
        {p.buying.kind === "loading" && <Busy>Reading your Wallet…</Busy>}
        {p.buying.kind === "unread" && (
          <div className="pw-state" role="alert">
            <p>{unreadLine(p.buying)}</p>
            <Button size="sm" onClick={p.onReload}>Try again</Button>
          </div>
        )}
        <Button variant="money" size="lg" block disabled>Buy Gemas</Button>
      </div>
    );
  }
  const picked = parseGemaCount(p.gemasText);
  const { problem } = plan;
  const submitOff = problem !== null || !plan.quote || !p.canSign;
  return (
    <form className="pw-sheet" onSubmit={(e) => { e.preventDefault(); if (!submitOff) p.onSubmit(); }}>
      <div className="pw-panel cut">
        <div className="pw-panel-head"><span className="label">How many Gemas</span><span className="meta">1 Gema = $1</span></div>
        <label className="pw-fig">
          <GemaMark size={30} glint />
          <input inputMode="numeric" aria-label="Gemas to buy" value={p.gemasText} onChange={(e) => p.onGemasText(e.target.value.replace(/\D/g, "").slice(0, 6))} />
          <span>Gemas</span>
        </label>
        <div className="pw-quick">
          {QUICK.map((n) => (
            <button key={n} type="button" className="cut" aria-pressed={picked === BigInt(n)} onClick={() => p.onGemasText(String(n))}>{n}</button>
          ))}
        </div>
        {p.hasUsdo && (
          <div className="pw-coin" role="radiogroup" aria-label="Pay with">
            {(["usdc", "usdo"] as const).map((c) => (
              <button key={c} type="button" role="radio" className="cut" aria-checked={p.payWith === c} onClick={() => p.onPayWith(c)}>
                Pay with {COIN[c]}
              </button>
            ))}
          </div>
        )}
      </div>
      {plan.quote && (
        <dl className="pw-lines">
          <div><dt>You pay</dt><dd>{fmtUsd6(plan.quote.amount)} {p.payWith === "usdo" ? "from Cash" : COIN[p.payWith]}</dd></div>
          <div><dt>Purchase Fee {fmtPct(plan.maxFeeBps)}</dt><dd>{fmtUsd6(plan.quote.fee)}</dd></div>
          <div><dt>Goes to this Tournament’s Pool</dt><dd>{fmtUsd6(plan.quote.toPool)}</dd></div>
          <div className="get"><dt>You get</dt><dd>{fmtGemasBase(plan.quote.amount)} {plan.quote.amount === GEMA ? "Gema" : "Gemas"}</dd></div>
        </dl>
      )}
      {problem?.kind === "short" && (
        <p className="pw-problem" role="alert">
          {problem.coin === "USDC"
            ? `You have ${fmtUsd6(problem.have)} USDC and this needs ${fmtUsd6(problem.need)}. Add USDC to your wallet, or pick fewer Gemas.`
            : `You have ${fmtUsd6(problem.have)} in Cash and this needs ${fmtUsd6(problem.need)}. Pay with USDC, or pick fewer Gemas.`}
        </p>
      )}
      {problem?.kind === "amount" && <p className="pw-problem">Pick at least 1 Gema.</p>}
      {p.changed && <p className="pw-problem" role="alert">This changed while the sheet was open. Check it and buy again.</p>}
      {!problem && purchaseLine(p.buying) && <p className="pw-fine">{purchaseLine(p.buying)}</p>}
      <p className="pw-fine">Gemas are for playing: you can’t sell them or cash them out. Tesoro takes a fee when you buy Gemas, not when you play.</p>
      <Button type="submit" variant="money" size="lg" block disabled={submitOff}>
        {plan.quote && !problem ? `Buy ${fmtGemasBase(plan.quote.amount)} ${plan.quote.amount === GEMA ? "Gema" : "Gemas"} for ${fmtUsd6(plan.quote.amount)}` : "Buy Gemas"}
      </Button>
    </form>
  );
}

/** The one Buy Gemas sheet: signs `buy_gemas` with the Purchase Fee shown as the most it will take. */
export function BuyGemasSheet({ open, onClose, intent }: { open: boolean; onClose: () => void; intent: DepositIntent | null }) {
  return (
    <Sheet open={open} onClose={onClose} title="Buy Gemas" className="pw-buy">
      {open && <BuyGemasForm onClose={onClose} intent={intent} />}
    </Sheet>
  );
}

function BuyGemasForm({ onClose, intent }: { onClose: () => void; intent: DepositIntent | null }) {
  const account = useAccount();
  const { wallet, auth, gemas, refresh } = account;
  const [step, setStep] = useState<BuyStep>("form");
  // A game that sent the Player here says how many Gemas its entry needs: suggest the ones they are short, from the
  // latest read, until the Player types their own amount.
  const short = intent?.need ? Math.max(1, intent.need - gemas.available) : null;
  const [typed, setTyped] = useState<string | null>(null);
  const gemasText = typed ?? String(short ?? 10);
  const [payWith, setPayWith] = useState<PayWith>("usdc");
  const [error, setError] = useState<string | null>(null);
  const [bought, setBought] = useState(0n);
  const [earlier, setEarlier] = useState(false);
  const age = useAgeQuestion(auth.signer, auth.getAccessToken);

  const balances = useMemo(() => ({ usdc: wallet?.usdc ?? 0n, usdo: wallet?.usdo ?? 0n }), [wallet]);
  const hasUsdo = balances.usdo > 0n;
  const coin: PayWith = payWith === "usdo" && !hasUsdo ? "usdc" : payWith;
  const plan = buyPlan(wallet?.config ?? null, balances, { gemas: parseGemaCount(gemasText) ?? 0n, payWith: coin, freeUsdc: FREE_TEST_USDC });
  // The sheet's clock ticks every 15 s; a press checks the answer again at that moment (`checkedAt`) and shows it if it moved.
  const clock = useNowSecs();
  const [checkedAt, setCheckedAt] = useState(0);
  const [changed, setChanged] = useState(false);
  const [stopped, setStopped] = useState(false);
  const paused = usePurchasesPaused();
  const buying = whilePaused(buyingFor(account, Math.max(clock, checkedAt)), paused);

  const lastPurchase = useLastMove("purchase", auth.addresses.solana, (last) => {
    if (last.step === "done") setBought(last.amount / GEMA);
    if (last.step === "error") setError(last.error);
    setEarlier(true);
    setStep(last.step);
  }, refresh);

  const submit = async () => {
    if (!auth.signer || !wallet || !canBuy(buying) || plan.problem || !plan.quote) return;
    const at = nowSecs();
    const fresh = whilePaused(buyingFor(account, at), paused);
    setCheckedAt(at);
    setChanged(!sameBuying(fresh, buying));
    if (!sameBuying(fresh, buying) || (await lastPurchase.check())) return;
    setEarlier(false);
    setStopped(false);
    setStep("working");
    setError(null);
    try {
      await buyGemas(auth.signer, auth.getAccessToken, wallet, plan, at, lastPurchase.warned.current);
      setBought(plan.quote.amount / GEMA);
      setStep("done");
      await refresh();
    } catch (e) {
      if (age.asks(e)) setStep("form");
      else if (e instanceof PurchasesClosedError) {
        setStopped(true);
        setStep("form");
      }
      else {
        setError(walletError(e));
        setStep("error");
      }
      await refresh();
    }
  };

  return (
    <BuyGemasView
      step={step}
      gemasText={gemasText}
      onGemasText={setTyped}
      payWith={coin}
      onPayWith={setPayWith}
      hasUsdo={hasUsdo}
      plan={plan}
      error={error}
      bought={bought}
      earlier={earlier}
      canSign={Boolean(auth.signer && wallet)}
      buying={buying}
      changed={changed}
      stopped={stopped}
      back={backLink(intent)}
      age={age.open ? { busy: age.busy, error: age.error, onConfirm: () => void age.confirm().then((ok) => (ok ? submit() : undefined)), onDecline: age.close } : null}
      onSubmit={() => void submit()}
      onRetry={() => setStep("form")}
      onReload={() => void refresh()}
      onClose={onClose}
    />
  );
}

