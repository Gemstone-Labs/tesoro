import { EnterMatch } from "@/components/match/EnterMatch";
import { ENTRY_SIZES } from "@/lib/cluster-settings";
import { opponentFromParam } from "@/lib/rematch";
import { assetFromParam, gameFromParam } from "@/lib/game-params";

export default async function NewChallengePage({ searchParams }: PageProps<"/play/challenge">) {
  const sp = await searchParams;
  const entry = ENTRY_SIZES.find((e) => String(e) === sp.entry) ?? ENTRY_SIZES[1];
  const game = gameFromParam(sp.game);
  return <EnterMatch kind="challenge-new" entry={entry} game={game} asset={assetFromParam(sp.asset)} opponent={opponentFromParam(sp.opponent)} />;
}
