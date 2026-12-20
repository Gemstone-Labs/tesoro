import type { GameId } from "./mock/types";

/** A key per Game: adding a Game id to `GameId` fails type checking here until it is listed. */
const KNOWN = { "block-puzzle": true, holdem: true, "trading-duel": true, vanguard: true } satisfies Record<GameId, true>;

const known = (v: unknown): v is GameId => typeof v === "string" && Object.hasOwn(KNOWN, v);

/** Game ids named in a comma-separated list; unknown names are ignored. */
export const parseHiddenGames = (raw: string | undefined): ReadonlySet<GameId> =>
  new Set((raw ?? "").split(",").map((s) => s.trim()).filter(known));

/**
 * The one switch that keeps a Game off an environment: NEXT_PUBLIC_HIDDEN_GAMES=vanguard on Vercel Production.
 * Unset (staging, local) hides nothing. Next inlines NEXT_PUBLIC_ variables only when written out in full.
 */
export const HIDDEN_GAMES = parseHiddenGames(process.env.NEXT_PUBLIC_HIDDEN_GAMES);

export const isHiddenGame = (g: GameId): boolean => HIDDEN_GAMES.has(g);

/**
 * Railcar is being built: its rulebook, Help answer and Risks and Terms lines show only where NEXT_PUBLIC_SHOW_RAILCAR=1.
 * Unset on Production until Railcar launches.
 */
export const RAILCAR_SHOWN = process.env.NEXT_PUBLIC_SHOW_RAILCAR === "1";


/** Every Game shown here, in the order the app lists them. */
export const GAME_LIST = (Object.keys(KNOWN) as GameId[]).filter((g) => !HIDDEN_GAMES.has(g));

/** A Game id that exists and is not hidden here. A hidden Game reads as unknown everywhere (404, falls back, refused). */
export const isGameId = (v: unknown): v is GameId => known(v) && !HIDDEN_GAMES.has(v);

/**
 * Whether a history row's Game is shown here. Staging and Production share one history, so rows of Games this build
 * does not show (Railcar before its launch, a program the build does not know) reach Production: only shown Games pass.
 */
export const historyGameShown = (game: string): boolean => isGameId(game) || (RAILCAR_SHOWN && game === "railcar");

/** The history's Game ids shown here: what a history read asks for by name. */
export const HISTORY_GAMES: readonly string[] = [...Object.keys(KNOWN), "railcar"].filter(historyGameShown);

/** Every head-to-head Game ranked in the one fixed order every Player's entry uses: a new `GameId` fails type checking here until it is ranked. */
const QUICK_PLAY_RANK = { vanguard: 0, holdem: 1, "trading-duel": 2, "block-puzzle": 3 } satisfies Record<GameId, number>;

/** The head-to-head Games Quick play can search across, in that fixed order (Railcar has its own page). */
export const QUICK_PLAY_GAMES: readonly GameId[] = (Object.keys(QUICK_PLAY_RANK) as GameId[])
  .sort((a, b) => QUICK_PLAY_RANK[a] - QUICK_PLAY_RANK[b])
  .filter((g) => !HIDDEN_GAMES.has(g));

/** The Games of a `?games=holdem,vanguard` Quick play link, in the fixed order; unknown names are dropped. */
export const quickGamesFromParam = (raw: string | undefined): GameId[] => {
  const asked = new Set((raw ?? "").split(","));
  return QUICK_PLAY_GAMES.filter((g) => asked.has(g));
};
