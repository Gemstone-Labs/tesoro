"use client";

import { Button } from "@/components/ui";
import { useAccount } from "@/lib/account";
import { accountKeyOf } from "@/lib/chain/account-key";
import { ID_CHECK } from "@/lib/tournament/id-check";
import { claimKey, openClaims } from "@/lib/tournament/claims";
import { useServerNow, useTournament } from "@/lib/tournament/useTournament";
import { prizeName, usd, when } from "@/lib/tournament/words";
import "./claim-cards.css";

/** A gold card for each big prize the Player can still claim (Play, Wallet and Tournament). It stays until the prize is claimed or its time ends. */
export function ClaimCards() {
  const { auth, snapshot } = useAccount();
  const { data } = useTournament();
  const now = useServerNow(data?.now);
  const me = snapshot?.accountKey.toBase58() ?? (auth.addresses?.solana ? accountKeyOf(auth.addresses.solana) : null);
  if (!data || auth.status !== "signed-in") return null;
  return openClaims(data.past, me, now ?? data.now).map(({ t, p }) => (
    <section key={claimKey(t.n, p.arg)} className="cut cut-card tn-claim" aria-label="A prize to claim">
      <p>
        <b>You won the {prizeName(p).toLowerCase()} of Tournament {t.n}: {usd(p.amount)}.</b> Claim it{ID_CHECK ? " after a quick ID check," : ""} before {when(t.claimUntil)}.
      </p>
      <Button variant="money" href={`/tournament/claim?n=${t.n}&prize=${p.arg}`}>Claim</Button>
    </section>
  ));
}
