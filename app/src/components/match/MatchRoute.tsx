"use client";

import { useEffect, useState } from "react";
import { HoldemMatchView } from "@/games/holdem/HoldemMatchView";
import { TradingDuelMatchView } from "@/games/trading-duel/TradingDuelMatchView";
import { VanguardMatchView } from "@/games/vanguard/VanguardMatchView";
import { getChain } from "@/lib/chain/client";
import { matchAddressOf } from "@/lib/chain/match-id";
import { gameOf, readClosedMatch } from "@/lib/chain/read";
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
  // Kept with its Match: a link to another one must not show this one's Game.
  const [told, setTold] = useState<{ matchId: string; game: RouteGame } | null>(null);
  const [unreached, setUnreached] = useState<string | null>(null);
  // A Match this tab just opened is routed at once from what the entry knew. A key that names no Match: Block Burst's page says so.
  const game = matchAddressOf(matchId) ? (told?.matchId === matchId ? told.game : (enteredHint(matchId)?.game ?? null)) : "block-puzzle";
  const { snapshot } = useAccount();
  const merge = useQueueMerge(matchId);

  useEffect(() => {
    const address = matchAddressOf(matchId);
    if (!address) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = 1_000;
    const read = async () => {
      try {
        const state: any = await getChain().core.account.matchState.fetchNullable(address);
        // A closed account: the history row names its Game. No Match at all: Block Burst's view says so.
        // A program this app does not play is shown as such, never as Block Burst.
        const g = state ? gameOf(new PublicKey(Uint8Array.from(state.inner.game))) : ((await readClosedMatch(matchId, null))?.game ?? "block-puzzle");
        if (live) setTold({ matchId, game: g ?? "unknown" });
      } catch {
        // Nobody said which Game this is, so no Game's page is shown until somebody does.
        if (!live) return;
        setUnreached(matchId);
        timer = setTimeout(read, wait);
        wait = Math.min(wait * 2, 5_000);
      }
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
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
        return <MatchStageLoading me={snapshot?.accountKey.toBase58() ?? null} step={unreached === matchId ? "We can’t reach this Match yet. Trying again" : undefined} />;
      default:
        return game satisfies never;
    }
  }
}
