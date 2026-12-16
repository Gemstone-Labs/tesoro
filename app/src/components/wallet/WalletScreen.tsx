"use client";

import { Button, GemaMark } from "@/components/ui";
import type { WalletState } from "@/lib/chain/core/state";
import { fmtEnds, fmtGemasBase, fmtUsd6 } from "@/lib/wallet/plan";
import { USDO } from "@/lib/chain/core/money";
import "./wallet.css";

/** What Cash out says when it is off. */
export const CASH_OUT_REASON = "You can cash out once you have 1 USDO.";

/**
 * The Wallet: the Player's Gemas, their USDO, this Tournament's TXP and the Pool, with Buy Gemas and Cash out.
 * `wallet` is null while the first read is pending.
 */
export function WalletScreen({ wallet, onBuy, onCashOut }: { wallet: WalletState | null; onBuy: () => void; onCashOut: () => void }) {
  const loading = wallet === null;
  const gemas = wallet?.account?.gemas ?? 0n;
  const usdo = wallet?.usdo ?? 0n;
  const t = wallet?.tournament ?? null;
  const canCashOut = usdo >= USDO;
  return (
    <div className="pw-page">
      <header className="pw-head">
        <h1 className="page-title">Wallet</h1>
        <div className="pw-actions">
          <Button variant="money" size="lg" onClick={onBuy}>Buy Gemas</Button>
          <Button size="lg" onClick={onCashOut} disabled={loading || !canCashOut} aria-describedby={canCashOut ? undefined : "pw-cash-reason"}>Cash out</Button>
        </div>
      </header>
      <section className="cut cut-frame pw-hero" aria-label="Your Gemas" aria-busy={loading}>
        <div className="pw-balance">
          <GemaMark size={64} glint />
          <b className="tnum">{loading ? "—" : fmtGemasBase(gemas)}</b>
          <span>Gemas</span>
        </div>
        {!canCashOut && !loading && <p id="pw-cash-reason" className="pw-reason">{CASH_OUT_REASON}</p>}
        <div className="pw-grid">
          <div className="pw-tile cut">
            <h2>USDO</h2>
            <b className="tnum">{loading ? "—" : fmtUsd6(usdo)}</b>
            <p>What you can cash out as USDC.</p>
          </div>
          <div className="pw-tile cut em">
            <h2>{t ? `Your TXP, Tournament ${t.n}` : "Your TXP"}</h2>
            <b className="tnum">{loading ? "—" : wallet.txp.toLocaleString("en-US")}</b>
            <p>{t ? `Tournament ${t.n} ends ${fmtEnds(t.end)}.` : "A Tournament starts with the next purchase."}</p>
          </div>
          <div className="pw-tile cut">
            <h2>Pool</h2>
            <b className="tnum">{loading ? "—" : fmtUsd6(t?.pool ?? 0n)}</b>
            <p>Prizes are paid from this Tournament’s Pool.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
