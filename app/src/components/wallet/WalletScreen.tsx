"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { ChevronRight } from "lucide-react";
import { Button, GemaMark } from "@/components/ui";
import type { WalletState } from "@/lib/chain/core/state";
import { canBuy, NOT_SET_UP, purchaseLine, readOk, UNAVAILABLE, unreadLine, type Buying } from "@/lib/wallet/buying";
import { fmtGemasBase, fmtUsd6 } from "@/lib/wallet/plan";
import { USDO } from "@/lib/chain/core/money";
import "./wallet.css";

/** What the Wallet says when there is too little to cash out. */
export const CASH_OUT_REASON = "You can cash out from $1.00.";

/** What the Gemas card says about buying, when there is more to say than "Buy Gemas". */
function buyLine(b: Buying): string | null {
  if (b.kind === "not-set-up") return NOT_SET_UP;
  if (b.kind === "opens-next" && b.opens.length === 1) {
    return b.ended === null ? "A Tournament starts with the next purchase." : `Tournament ${b.ended} has ended. The next purchase starts a new one.`;
  }
  return purchaseLine(b, "The next purchase");
}

/**
 * The Wallet: the Gemas a Player plays with, first and largest, then the cash (their USDO) they can take out, then one line
 * to the running Tournament. `buying` (from `useBuying`) decides what shows: no balance is readable before setup.
 */
export function WalletScreen({ wallet, buying, onRetry, onBuy, onCashOut }: {
  wallet: WalletState | null;
  buying: Buying;
  onRetry?: () => void;
  onBuy: () => void;
  onCashOut: () => void;
}) {
  const loading = buying.kind === "loading";
  const failed = buying.kind === "unavailable" || buying.kind === "unread";
  const shown = readOk(buying);
  const usdo = wallet?.usdo ?? 0n;
  // Cash out needs a good read and a Config, not a Tournament that sells.
  const canCashOut = shown && usdo >= USDO;
  const tooLittle = shown && !canCashOut;
  const line = buyLine(buying);
  const gemas = loading ? "—" : fmtGemasBase(wallet?.account?.gemas ?? 0n);
  const cash = shown ? fmtUsd6(usdo) : "—";
  const t = shown ? wallet?.tournament : null;
  return (
    <div className="pw-page">
      <h1 className="page-title">Wallet</h1>
      <div className="pw-cards">
        <section className="cut cut-frame pw-card pw-gemas" aria-labelledby="pw-gemas-h" aria-busy={loading}>
          <div className="pw-sum">
            <h2 id="pw-gemas-h">Gemas</h2>
            {buying.kind === "unavailable" ? (
              <p role="status">{UNAVAILABLE}</p>
            ) : buying.kind === "unread" ? (
              <div className="pw-state" role="alert">
                <p>{unreadLine(buying)}</p>
                {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
              </div>
            ) : (
              <>
                <b className="tnum" style={{ "--chars": gemas.length } as CSSProperties}>{gemas}</b>
                {loading ? <p role="status">Reading your Wallet…</p> : <p>For playing Matches</p>}
              </>
            )}
          </div>
          <GemaMark size={148} glint />
          <Button variant="money" size="lg" block onClick={onBuy} disabled={!canBuy(buying)} aria-describedby={line ? "pw-buy-line" : undefined}>Buy Gemas</Button>
          {line && <p id="pw-buy-line" className="pw-line" role="status">{line}</p>}
        </section>
        {!failed && (
          <section className="cut cut-frame pw-card pw-cash-card" aria-labelledby="pw-cash-h" aria-busy={loading}>
            <div className="pw-sum">
              <h2 id="pw-cash-h">Cash</h2>
              <b className="tnum" style={{ "--chars": cash.length } as CSSProperties}>{cash}</b>
            </div>
            <p className="pw-note">From prizes. Paid out as USDC. {tooLittle && <span id="pw-cash-reason">{CASH_OUT_REASON}</span>}</p>
            <Button size="lg" onClick={onCashOut} disabled={!canCashOut} aria-describedby={tooLittle ? "pw-cash-reason" : undefined}>Cash out</Button>
          </section>
        )}
        {t && (
          <Link href="/tournament" className="cut cut-card pw-tour">
            <span>Tournament {t.n.toString()}</span>
            <b className="tnum">{(wallet?.txp ?? 0n).toLocaleString("en-US")} TXP</b>
            <ChevronRight size={20} aria-hidden="true" />
          </Link>
        )}
      </div>
    </div>
  );
}
