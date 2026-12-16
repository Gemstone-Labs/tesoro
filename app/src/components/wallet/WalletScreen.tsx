"use client";

import { Busy, Button, GemaMark } from "@/components/ui";
import type { WalletState } from "@/lib/chain/core/state";
import { canBuy, NOT_SET_UP, purchaseLine, readOk, UNAVAILABLE, unreadLine, type Buying } from "@/lib/wallet/buying";
import { fmtEnds, fmtGemasBase, fmtUsd6 } from "@/lib/wallet/plan";
import { USDO } from "@/lib/chain/core/money";
import "./wallet.css";

/** What Cash out says when it is off. */
export const CASH_OUT_REASON = "You can cash out once you have 1 USDO.";

function tournamentLine(b: Buying): string {
  if (b.kind === "open") return `Tournament ${b.n} ends ${fmtEnds(b.end)}.`;
  if (b.kind === "behind" || b.kind === "away" || (b.kind === "opens-next" && b.opens.length > 1)) return purchaseLine(b, "The next purchase")!;
  if (b.kind === "opens-next" && b.ended !== null) return `Tournament ${b.ended} has ended. The next purchase starts a new one.`;
  return "A Tournament starts with the next purchase.";
}

/**
 * The Wallet: the Player's Gemas, their USDO, this Tournament's TXP and the Pool, with Buy Gemas and Cash out.
 * `buying` (from `useBuying`) decides what shows: only Gemas are readable before setup.
 */
export function WalletScreen({ wallet, buying, onRetry, onBuy, onCashOut }: {
  wallet: WalletState | null;
  buying: Buying;
  onRetry?: () => void;
  onBuy: () => void;
  onCashOut: () => void;
}) {
  const loading = buying.kind === "loading";
  const notSetUp = buying.kind === "not-set-up";
  const buyable = canBuy(buying);
  const gemas = wallet?.account?.gemas ?? 0n;
  const usdo = wallet?.usdo ?? 0n;
  const t = wallet?.tournament ?? null;
  const hasUsdo = usdo >= USDO;
  // Cash out needs a good read and a Config, not a Tournament that sells.
  const shown = readOk(buying);
  const canCashOut = shown && hasUsdo;
  const cashOutWhy = notSetUp ? "pw-setup" : shown && !hasUsdo ? "pw-cash-reason" : undefined;
  return (
    <div className="pw-page">
      <header className="pw-head">
        <h1 className="page-title">Wallet</h1>
        <div className="pw-actions">
          <Button variant="money" size="lg" onClick={onBuy} disabled={!buyable} aria-describedby={notSetUp ? "pw-setup" : undefined}>Buy Gemas</Button>
          <Button size="lg" onClick={onCashOut} disabled={!canCashOut} aria-describedby={cashOutWhy}>Cash out</Button>
        </div>
      </header>
      {buying.kind === "unavailable" ? (
        <section className="cut cut-frame pw-hero" aria-label="Your Gemas">
          <p className="pw-reason" role="status">{UNAVAILABLE}</p>
        </section>
      ) : buying.kind === "unread" ? (
        <section className="cut cut-frame pw-hero" aria-label="Your Gemas">
          <div className="pw-state" role="alert">
            <p>{unreadLine(buying)}</p>
            {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
          </div>
        </section>
      ) : (
        <section className="cut cut-frame pw-hero" aria-label="Your Gemas" aria-busy={loading}>
          {loading && <Busy>Reading your Wallet…</Busy>}
          <div className="pw-balance">
            <GemaMark size={64} glint />
            <b className="tnum">{loading ? "—" : fmtGemasBase(gemas)}</b>
            <span>Gemas</span>
          </div>
          {notSetUp && <p id="pw-setup" className="pw-reason" role="status">{NOT_SET_UP}</p>}
          {shown && !hasUsdo && <p id="pw-cash-reason" className="pw-reason">{CASH_OUT_REASON}</p>}
          {!notSetUp && (
            <div className="pw-grid">
              <div className="pw-tile cut">
                <h2>USDO</h2>
                <b className="tnum">{loading ? "—" : fmtUsd6(usdo)}</b>
                <p>What you can cash out as USDC.</p>
              </div>
              <div className="pw-tile cut em">
                <h2>{t ? `Your TXP, Tournament ${t.n}` : "Your TXP"}</h2>
                <b className="tnum">{loading ? "—" : (wallet?.txp ?? 0n).toLocaleString("en-US")}</b>
                {!loading && <p>{tournamentLine(buying)}</p>}
              </div>
              <div className="pw-tile cut">
                <h2>Pool</h2>
                <b className="tnum">{loading ? "—" : fmtUsd6(t?.pool ?? 0n)}</b>
                <p>Prizes are paid from this Tournament’s Pool.</p>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
