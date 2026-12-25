import { EnterMatch } from "@/components/match/EnterMatch";
import { ENTRY_SIZES } from "@/lib/cluster-settings";
import { gameFromParam } from "@/lib/game-params";
import { quickGamesFromParam } from "@/lib/games";
import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Find a Match · ${BRAND.name}` };

export default async function QueuePage({ searchParams }: PageProps<"/play/queue">) {
  const sp = await searchParams;
  const entry = ENTRY_SIZES.find((e) => String(e) === sp.entry) ?? ENTRY_SIZES[1];
  const game = gameFromParam(sp.game);
  const quick = quickGamesFromParam(typeof sp.games === "string" ? sp.games : undefined);
  if (quick.length > 0) return <EnterMatch kind="queue" entry={entry} game={quick[0]} games={quick} />;
  return <EnterMatch kind="queue" entry={entry} game={game} />;
}
