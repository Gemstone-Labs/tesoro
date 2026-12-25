import type { GameId } from "./mock/types";
import type { HistoryGame } from "./chain/history";
import { isGameId } from "./games";

type Param = string | string[] | undefined;
const first = (v: Param) => (Array.isArray(v) ? v[0] : v);

/** The `?game=` of a play link; Block Burst when absent or unknown. */
export function gameFromParam(v: Param): GameId {
  const g = first(v);
  return isGameId(g) ? g : "block-puzzle";
}

/**
 * The query prefix a play link carries for a Game: "" for Block Burst, else `game=holdem&`. Always ends with `&` when not
 * empty, so `entry=` can follow.
 */
export function gameQuery(game: GameId): string {
  return game === "block-puzzle" ? "" : `game=${game}&`;
}

/** Practice as offered to a visitor with no Account. */
export const PRACTICE_FREE = "Practice free · no account";

/** The free practice page of a Game. */
export function practiceHref(game: HistoryGame): string {
  if (game === "block-puzzle") return "/play/practice";
  if (game === "railcar") return "/play/practice?game=railcar";
  return `/play/practice?${gameQuery(game).replace(/&$/, "")}`;
}

/** The Challenge link of a Game at the default entry. */
export function challengeHref(game: GameId): string {
  return `/play/challenge${game === "block-puzzle" ? "" : `?${gameQuery(game).replace(/&$/, "")}`}`;
}
