"use client";

import { Suspense } from "react";
import { notFound, useSearchParams } from "next/navigation";
import { MatchResult, type Outcome } from "@/components/match/MatchResult";
import { DEV_WALLET } from "@/lib/chain/config";
import { match } from "@/lib/chain/fixture";
import { matchDelta } from "@/lib/chain/ledger";
import type { ChainMatch } from "@/lib/chain/read";
import type { GameId } from "@/lib/mock";
import { winTxp } from "@/lib/tournament/win";

/** DEV ONLY (NEXT_PUBLIC_DEV_WALLET=1): every Match result variant on fixtures. `?case=won|lost|draw|refunded|holdem-won|holdem-lost|trading-duel-won|vanguard-won`. */
function Preview() {
  const c = useSearchParams().get("case") ?? "won";
  const game: GameId = c.startsWith("holdem") ? "holdem" : c.startsWith("trading-duel") ? "trading-duel" : c.startsWith("vanguard") ? "vanguard" : "block-puzzle";
  const won = !["lost", "holdem-lost"].includes(c);
  let m: ChainMatch = match(game, 10, won, 2, [151, 42]);
  if (c === "draw" && m.session) m = { ...m, session: { ...m.session, result: "draw", scores: [88, 88] } };
  if (c === "refunded") m = { ...m, status: "refunded", session: null, winner: null };
  const outcome: Outcome = c === "refunded" ? "refunded" : c === "draw" ? "draw" : won ? "won" : "lost";
  const delta = matchDelta(m);
  return (
    <MatchResult
      game={game}
      outcome={outcome}
      delta={delta}
      entry={m.entry}
      playAgainHref="/play/queue"
      matchId={m.id}
      isPrivate={false}
      txp={won ? winTxp(m.entry) : 0}
      opponent={m.opponent}
    />
  );
}

export default function ResultPreview() {
  if (!DEV_WALLET) notFound();
  return (
    <Suspense>
      <Preview />
    </Suspense>
  );
}
