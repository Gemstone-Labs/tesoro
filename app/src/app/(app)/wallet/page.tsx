"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Button, Card } from "@/components/ui";
import { ClaimCards } from "@/components/tournament/ClaimCards";
import { CashOutSheet } from "@/components/wallet/CashOutSheet";
import { WalletScreen } from "@/components/wallet/WalletScreen";
import { useAccount } from "@/lib/account";
import { useBuying } from "@/lib/wallet/useBuying";
import { requestDeposit } from "@/lib/deposit/bus";
import { readGemasQuery } from "@/lib/deposit/query";

export default function WalletPage() {
  return (
    <Suspense>
      <Wallet />
    </Suspense>
  );
}

/** `/wallet?deposit=1` (a game that needs Gemas, old links and `/vault?deposit=1`) opens the Buy Gemas sheet, then drops the query. */
function useGemasQuery(ready: boolean) {
  const params = useSearchParams();
  const router = useRouter();
  const { wanted, intent } = readGemasQuery(params);
  const game = intent?.game;
  const need = intent?.need;
  useEffect(() => {
    if (!wanted || !ready) return;
    requestDeposit(game ? { game, need: need ?? null } : null);
    router.replace("/wallet");
  }, [wanted, ready, game, need, router]);
}

function Wallet() {
  const account = useAccount();
  const { auth, wallet, refresh } = account;
  const buying = useBuying(account);
  const [cashing, setCashing] = useState(false);
  useGemasQuery(auth.status === "signed-in" || auth.status === "signed-out");

  if (auth.status === "signed-out") {
    return (
      <Card large as="section" aria-label="Sign in to see your Wallet">
        <div className="stack">
          <h1 className="page-title">Wallet</h1>
          <p className="meta">Your Gemas, USDO and TXP belong to your Account. Sign in to see them.</p>
          <Button block onClick={() => auth.openSignIn()}>Sign in</Button>
        </div>
      </Card>
    );
  }

  return (
    <>
      <ClaimCards />
      <WalletScreen wallet={wallet} buying={buying} onRetry={() => void refresh()} onBuy={() => requestDeposit()} onCashOut={() => setCashing(true)} />
      <CashOutSheet open={cashing} onClose={() => setCashing(false)} />
    </>
  );
}
