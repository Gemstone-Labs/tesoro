"use client";

import { useEffect, useState } from "react";
import { HoldemMatchView } from "@/games/holdem/HoldemMatchView";
import { TradingDuelMatchView } from "@/games/trading-duel/TradingDuelMatchView";
import { VanguardMatchView } from "@/games/vanguard/VanguardMatchView";
import { getChain } from "@/lib/chain/client";
import { matchAddressOf } from "@/lib/chain/match-id";
import { fetchClosedMatch, gameOf } from "@/lib/chain/read";
import { enteredHint } from "@/lib/chain/entered-hint";
import { PublicKey } from "@solana/web3.js";
import { useAccount } from "@/lib/account";
import type { GameId } from "@/lib/mock";
import { BRAND } from "@/lib/brand";
import { MatchStageLoading } from "./MatchStage";
import { Arena } from "@/games/fx";
import { MatchView } from "./MatchView";
import { useQueueMerge } from "@/lib/chain/useQueueMerge";
import Link from "next/link";

type RouteGame = GameId | "unknown";

/** Picks the Match view by the Game the tesoro_core Match belongs to. */
export function MatchRoute({ matchId }: { matchId: string }) {
  // A Match this tab just opened is routed at once from what the entry knew.
  const [game, setGame] = useState<RouteGame | null>(() => enteredHint(matchId)?.game ?? null);
  const { snapshot } = useAccount();
  const merge = useQueueMerge(matchId);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const address = matchAddressOf(matchId);
        const state: any = address ? await getChain().core.account.matchState.fetchNullable(address) : null;
        // A closed account: the history row names its Game. No Match at all (or a key that names none): Block Burst's view says so.
        // A program this app does not play is shown as such, never as Block Burst.
        const g = state ? gameOf(new PublicKey(Uint8Array.from(state.inner.game))) : ((await fetchClosedMatch(matchId, null).catch(() => null))?.game ?? "block-puzzle");
        if (live) setGame(g ?? "unknown");
      } catch {
        if (live) setGame("block-puzzle");
      }
    })();
    return () => {
      live = false;
    };
  }, [matchId]);

  // Moving into an older Match: the refund of this one must not flash up as its own result.
  if (merge.phase === "moving") return <MatchStageLoading game={game && game !== "unknown" ? game : undefined} me={snapshot?.accountKey.toBase58() ?? null} step={(merge.step ?? "Found an opponent in an older Match, moving you there").replace(/…+$/, "")} />;
  if (merge.phase === "failed")
    return (
      <p className="status err" role="alert">
        {merge.error} Check Continue in the Lobby, or <Link href="/play">enter the Queue again</Link>.
      </p>
    );

  // Beside the Game's page, never around it: the page stays mounted while the notice comes and goes.
  return (
    <>
      {merge.phase === "unread" && <p className="status" role="status">Solana isn’t answering right now. Your Match stays as it is, and we keep trying.</p>}
      {view()}
    </>
  );

  function view() {
    switch (game) {
      case "holdem":
        return <Arena key={matchId} game="holdem"><HoldemMatchView matchId={matchId} /></Arena>;
      case "trading-duel":
        return <Arena key={matchId} game="trading-duel"><TradingDuelMatchView matchId={matchId} /></Arena>;
      case "vanguard":
        return <Arena key={matchId} game="vanguard"><VanguardMatchView matchId={matchId} /></Arena>;
      case "block-puzzle":
        return <Arena key={matchId} game="block-puzzle"><MatchView matchId={matchId} /></Arena>;
      case "unknown":
        return <p className="status" role="status">This Match belongs to a Game this version of {BRAND.name} cannot show.</p>;
      case null:
        return <MatchStageLoading me={snapshot?.accountKey.toBase58() ?? null} />;
      default:
        return game satisfies never;
    }
  }
}
