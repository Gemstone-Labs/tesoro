import type { GameId } from "@/lib/mock/types";
import { QUICK_PLAY_GAMES } from "@/lib/games";

/** The Queue page link for a Quick play: the chosen Games in the fixed order, so every Player's entry searches them the same way. */
export function quickPlayHref(chosen: Iterable<GameId>, entry: number): string {
  const set = new Set(chosen);
  return `/play/queue?entry=${entry}&games=${QUICK_PLAY_GAMES.filter((g) => set.has(g)).join(",")}`;
}
