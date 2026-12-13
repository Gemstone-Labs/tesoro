"use client";

import { Button, GemaMark } from "@/components/ui";
import type { WalletState } from "@/lib/chain/core/state";
import { buyingOf, canBuy, NOT_SET_UP, type Buying } from "@/lib/wallet/buying";
import { fmtEnds, fmtGemasBase, fmtUsd6 } from "@/lib/wallet/plan";
import { USDO } from "@/lib/chain/core/money";
import "./wallet.css";

/** What Cash out says when it is off. */
export const CASH_OUT_REASON = "You can cash out once you have 1 USDO.";

/** The Wallet's read as `buyingOf` takes it. */
export const walletRead = (w: WalletState | null) => (w ? { setUp: w.config !== null, tournament: w.tournament } : null);

function tournamentLine(b: Buying): string {
  if (b.kind === "open") return `Tournament ${b.n} ends ${fmtEnds(b.end)}.`;
  if (b.kind === "opens-next" && b.ended !== null) return `Tournament ${b.ended} has ended. The next purchase starts a new one.`;
  return "A Tournament starts with the next purchase.";
}

/**
 * The Wallet: the Player's Gemas, their USDO, this Tournament's TXP and the Pool, with Buy Gemas and Cash out.
 * `wallet` is null until a read succeeds; `failed` says the last read failed.
 */
export function WalletScreen({ wallet, failed = false, onRetry, now, onBuy, onCashOut }: {
  wallet: WalletState | null;
  failed?: boolean;
  onRetry?: () => void;
  /** Unix seconds: whether the latest Tournament still sells. */
  now: number;
  onBuy: () => void;
  onCashOut: () => void;
}) {
  const buying = buyingOf(walletRead(wallet), { failed, now });
  const loading = buying.kind === "loading";
  const gemas = wallet?.account?.gemas ?? 0n;
  const usdo = wallet?.usdo ?? 0n;
  const t = wallet?.tournament ?? null;
  const live = canBuy(buying);
  const canCashOut = live && usdo >= USDO;
  const reason = buying.kind === "not-set-up" ? "pw-setup" : live && !canCashOut ? "pw-cash-reason" : undefined;
  return (
    <div className="pw-page">
      <header className="pw-head">
        <h1 className="page-title">Wallet</h1>
        <div className="pw-actions">
          <Button variant="money" size="lg" onClick={onBuy} disabled={!live} aria-describedby={buying.kind === "not-set-up" ? "pw-setup" : undefined}>Buy Gemas</Button>
          <Button size="lg" onClick={onCashOut} disabled={!canCashOut} aria-describedby={reason}>Cash out</Button>
        </div>
      </header>
      {buying.kind === "unread" ? (
        <section className="cut cut-frame pw-hero" aria-label="Your Gemas">
          <div className="pw-state" role="alert">
            <p>Your Wallet couldn’t be loaded.</p>
            {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
          </div>
        </section>
      ) : (
        <section className="cut cut-frame pw-hero" aria-label="Your Gemas" aria-busy={loading}>
          <div className="pw-balance">
            <GemaMark size={64} glint />
            <b className="tnum">{loading ? "—" : fmtGemasBase(gemas)}</b>
            <span>Gemas</span>
          </div>
          {buying.kind === "not-set-up" && <p id="pw-setup" className="pw-reason" role="status">{NOT_SET_UP}</p>}
          {live && !canCashOut && <p id="pw-cash-reason" className="pw-reason">{CASH_OUT_REASON}</p>}
          {buying.kind !== "not-set-up" && (
            <div className="pw-grid">
              <div className="pw-tile cut">
                <h2>USDO</h2>
                <b className="tnum">{loading ? "—" : fmtUsd6(usdo)}</b>
                <p>What you can cash out as USDC.</p>
              </div>
              <div className="pw-tile cut em">
                <h2>{t ? `Your TXP, Tournament ${t.n}` : "Your TXP"}</h2>
                <b className="tnum">{loading ? "—" : (wallet?.txp ?? 0n).toLocaleString("en-US")}</b>
                <p>{loading ? " " : tournamentLine(buying)}</p>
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
