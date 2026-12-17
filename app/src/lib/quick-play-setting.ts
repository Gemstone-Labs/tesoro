import { QUICK_PLAY_GAMES } from "./games";
import type { GameId } from "./mock/types";

/** Which head-to-head Games Quick play may use (one or more), set on the Player's own Account page. The entry is picked on each tap. */
export interface QuickPlaySetting {
  games: GameId[];
}

/** Signed out, or never set: every head-to-head Game. */
export const QUICK_PLAY_DEFAULT: QuickPlaySetting = { games: [...QUICK_PLAY_GAMES] };

const quickGames = (raw: unknown[]): GameId[] => {
  const asked = new Set(raw);
  return QUICK_PLAY_GAMES.filter((g) => asked.has(g));
};

/** The setting Quick play uses from what was stored (null when nothing was). When no stored Game exists here any more, every Game. */
export function quickPlaySettingOf(stored: { games: unknown } | null): QuickPlaySetting {
  const games = stored && Array.isArray(stored.games) ? quickGames(stored.games) : [];
  return games.length > 0 ? { games } : QUICK_PLAY_DEFAULT;
}

/** A setting a Player saves: at least one head-to-head Game and nothing else. Null when it is not one. */
export function parseQuickPlaySetting(raw: unknown): QuickPlaySetting | null {
  if (!raw || typeof raw !== "object") return null;
  const { games } = raw as Record<string, unknown>;
  if (!Array.isArray(games)) return null;
  const picked = quickGames(games);
  if (picked.length === 0 || picked.length !== new Set(games).size) return null;
  return { games: picked };
}
