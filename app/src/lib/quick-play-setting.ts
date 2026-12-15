import { ENTRY_SIZES } from "./cluster-settings";
import { QUICK_PLAY_GAMES } from "./games";
import type { EntrySize, GameId } from "./mock/types";

/** What Quick play enters with, set on the Player's own Account page: the head-to-head Games it may use (one or more) and the entry. */
export interface QuickPlaySetting {
  games: GameId[];
  entry: EntrySize;
}

/** Signed out, or never set: every head-to-head Game and the smallest entry. */
export const QUICK_PLAY_DEFAULT: QuickPlaySetting = { games: [...QUICK_PLAY_GAMES], entry: ENTRY_SIZES[0] };

const asList = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : []);
const quickGames = (raw: unknown): GameId[] => {
  const asked = new Set(asList(raw));
  return QUICK_PLAY_GAMES.filter((g) => asked.has(g));
};

/**
 * The setting Quick play uses from what was stored (null when nothing was). A part that no longer fits, such as a
 * Game hidden here since or an entry off the ladder, falls back to its default.
 */
export function quickPlaySettingOf(stored: { games: unknown; entry: unknown } | null): QuickPlaySetting {
  if (!stored) return QUICK_PLAY_DEFAULT;
  const games = quickGames(stored.games);
  return {
    games: games.length > 0 ? games : QUICK_PLAY_DEFAULT.games,
    entry: ENTRY_SIZES.includes(stored.entry as number) ? (stored.entry as number) : QUICK_PLAY_DEFAULT.entry,
  };
}

/** A setting a Player saves: at least one head-to-head Game, nothing else, and an entry on the ladder. Null when it is not one. */
export function parseQuickPlaySetting(raw: unknown): QuickPlaySetting | null {
  if (!raw || typeof raw !== "object") return null;
  const { games, entry } = raw as Record<string, unknown>;
  if (!Array.isArray(games) || typeof entry !== "number" || !ENTRY_SIZES.includes(entry)) return null;
  const picked = quickGames(games);
  if (picked.length === 0 || picked.length !== new Set(games).size) return null;
  return { games: picked, entry };
}
