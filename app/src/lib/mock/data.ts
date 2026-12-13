import type {
  Account,
  GameId,
  Match,
} from "./types";

/** Fixed clock so server and client render identically. */
export const MOCK_NOW = "2026-10-01T12:00:00Z";

export const account: Account = {
  id: "acct_you",
  displayName: "You",
  addresses: {
    solana: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  },
};

export const matches: Match[] = [
  { id: "m4", game: "block-puzzle", entry: 1000, opponent: "Bob", result: "won", gemasDelta: 1900, seed: "0x9f3a…c21e", playedAt: "2026-10-01T11:31:00Z", backed: false },
  { id: "m3", game: "holdem", entry: 500, opponent: "Carol", result: "won", gemasDelta: 950, seed: "0x51b0…7d04", playedAt: "2026-10-01T11:12:00Z", backed: false },
  { id: "m2", game: "block-puzzle", entry: 1000, opponent: "Mika", result: "lost", gemasDelta: -1000, seed: "0xa7c4…19be", playedAt: "2026-10-01T10:44:00Z", backed: false },
  { id: "m1", game: "block-puzzle", entry: 500, opponent: "Ines", result: "refunded", gemasDelta: 0, seed: "0x02de…88f1", playedAt: "2026-09-30T18:20:00Z", backed: false },
];

export const GAME_NAMES: Record<GameId, string> = {
  "block-puzzle": "Block Burst",
  holdem: "Buckshot Hold'em",
  "trading-duel": "Trading Duel",
  vanguard: "Vanguard",
};

