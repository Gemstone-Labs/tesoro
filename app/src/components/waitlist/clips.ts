import type { HistoryGame } from "@/lib/chain/history";

/** The Game each clip on the wall shows, clip 1 first (public/art/waitlist, cut by scripts/import-waitlist-clips.mjs). */
export const CLIP_GAMES: HistoryGame[] = ["block-puzzle", "holdem", "trading-duel", "vanguard", "railcar", "block-puzzle", "holdem", "trading-duel", "vanguard", "railcar"];
export const CLIP_IDS = CLIP_GAMES.map((_, i) => i + 1);
export const CLIP_SIZE = { width: 400, height: 400 };

/** Most clips playing at once; tiles past the cap show their poster. */
export const MAX_PLAYING = { wide: 10, phone: 6 };
