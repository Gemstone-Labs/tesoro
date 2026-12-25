// Storybook: the Tournament comes from the story (`parameters.screen.tournament`), never from /api/tournament.
import type { TournamentView } from "../../../../../src/lib/tournament/view";
import { screenData } from "../../../../../stories/screens/support/screen";
import { tournamentView } from "../../../../../stories/screens/support/tournament";

export { readView, useServerNow } from "../../../../../src/lib/tournament/useTournament";

export function useTournament(): { data: TournamentView | null; error: boolean; retry: () => void } {
  const kind = screenData().tournament ?? "live";
  const retry = () => {};
  if (kind === "loading") return { data: null, error: false, retry };
  if (kind === "error") return { data: null, error: true, retry };
  return { data: tournamentView(kind), error: false, retry };
}
