import { EnterMatch } from "@/components/match/EnterMatch";
import { ENTRY_SIZES } from "@/lib/cluster-settings";
import { opponentFromParam } from "@/lib/rematch";
import { gameFromParam } from "@/lib/game-params";
import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Challenge a friend · ${BRAND.name}` };

export default async function NewChallengePage({ searchParams }: PageProps<"/play/challenge">) {
  const sp = await searchParams;
  const entry = ENTRY_SIZES.find((e) => String(e) === sp.entry) ?? ENTRY_SIZES[1];
  const game = gameFromParam(sp.game);
  return <EnterMatch kind="challenge-new" entry={entry} game={game} opponent={opponentFromParam(sp.opponent)} />;
}
