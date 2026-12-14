import { PublicKey } from "@solana/web3.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { decodeMatchRecords } from "./events";
import { closeEvents, eventIx } from "./fixtures/core-delivery";
import { ingestMatchRecords } from "./ingest";
import { matchKeyOf } from "./match-key";
import { playerPassport } from "./reads";
import { testDb } from "./test-db";
import type { Rpc } from "./rpc";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : (seed * 7 + i) % 251))).toBase58();
const GAME = { holdem: key(101), bp: key(102) };
const gameOf = (p: string) => (p === GAME.holdem ? "holdem" : p === GAME.bp ? "block-puzzle" : null);
const [ALICE, BOB, DANA] = [1, 2, 4].map(key);
const pk = (s: string) => new PublicKey(s);
const T0 = 1_760_000_000;

interface Seed {
  opener: string;
  n: number;
  game: string;
  at: number;
  a: string;
  b: string | null;
  /** 0 win, 1 no-show, 2 draw, 3 cancelled, 6 refunded by the Game. */
  kind?: number;
  winner?: 0 | 1;
  private?: boolean;
}

const records = (s: Seed) =>
  decodeMatchRecords(
    closeEvents({
      opener: pk(s.opener), n: BigInt(s.n), game: pk(s.game), kind: s.kind ?? 0, winner: (s.kind ?? 0) === 0 ? s.winner : undefined,
      entry: 5_000_000n, private: s.private, a: pk(s.a), b: s.b ? pk(s.b) : null, tournament: 1n, openedAt: s.at, ts: s.at + 600,
    }).map((e) => eventIx(e.name, { ...e.data, asset: 0 })),
  );
const ingest = (rpc: Rpc, s: Seed) => ingestMatchRecords(rpc, records(s), { gameOf, signature: "sig", slot: 9 });
const all = () => true;

describe("Player Passport", () => {
  let rpc: Rpc;
  beforeAll(async () => {
    ({ rpc } = await testDb());
  });

  it("is empty for a Player with no settled Match", async () => {
    expect(await playerPassport(rpc, ALICE, all)).toEqual({ account: ALICE, played: 0, won: 0, lost: 0, draw: 0, refunded: 0, games: [], firstWin: null, recent: [] });
  });

  it("counts a loss, a draw, a refund and a no-show without a win or an achievement, and skips a Match nobody joined", async () => {
    await ingest(rpc, { opener: ALICE, n: 1, game: GAME.holdem, at: T0, a: ALICE, b: BOB, winner: 1 });
    await ingest(rpc, { opener: ALICE, n: 2, game: GAME.holdem, at: T0 + 10, a: ALICE, b: BOB, kind: 2 });
    await ingest(rpc, { opener: ALICE, n: 3, game: GAME.holdem, at: T0 + 20, a: ALICE, b: BOB, kind: 1 });
    await ingest(rpc, { opener: ALICE, n: 4, game: GAME.holdem, at: T0 + 30, a: ALICE, b: null, kind: 3 });
    await ingest(rpc, { opener: ALICE, n: 5, game: GAME.holdem, at: T0 + 40, a: ALICE, b: BOB, kind: 6 });
    const p = await playerPassport(rpc, ALICE, all);
    expect(p).toMatchObject({ played: 2, won: 0, lost: 1, draw: 1, refunded: 2, firstWin: null });
    expect(p.recent.map((r) => r.result)).toEqual(["refunded", "refunded", "draw", "lost"]);
  });

  it("records the first win with its opponent and Game, once, however often the history is replayed", async () => {
    const win: Seed = { opener: BOB, n: 10, game: GAME.bp, at: T0 + 100, a: BOB, b: ALICE, winner: 1 };
    await ingest(rpc, win);
    await ingest(rpc, win);
    await ingestMatchRecords(rpc, [...records(win)].reverse(), { gameOf, signature: "sig", slot: 9 });
    await ingest(rpc, { opener: ALICE, n: 11, game: GAME.holdem, at: T0 + 200, a: ALICE, b: DANA, winner: 0, private: true });
    const p = await playerPassport(rpc, ALICE, all);
    expect(p).toMatchObject({ played: 4, won: 2, lost: 1, draw: 1, refunded: 2 });
    expect(p.firstWin).toEqual({ id: matchKeyOf({ opener: BOB, n: 10n }), game: "block-puzzle", entry: 5, opp: BOB, at: (T0 + 100) * 1000 });
    expect(p.games).toEqual([
      { game: "holdem", played: 3, won: 1, lost: 1, draw: 1, refunded: 2 },
      { game: "block-puzzle", played: 1, won: 1, lost: 0, draw: 0, refunded: 0 },
    ]);
  });

  it("leaves out Games this environment hides and an unfinished Match", async () => {
    await ingestMatchRecords(rpc, records({ opener: ALICE, n: 12, game: GAME.holdem, at: T0 + 300, a: ALICE, b: BOB, winner: 0 }).filter((r) => r.type !== "settled"), { gameOf, signature: "sig", slot: 9 });
    const p = await playerPassport(rpc, ALICE, (g) => g !== "holdem");
    expect(p).toMatchObject({ played: 1, won: 1, lost: 0, draw: 0, refunded: 0 });
    expect(p.games.map((g) => g.game)).toEqual(["block-puzzle"]);
    expect((await playerPassport(rpc, ALICE, all)).played).toBe(4);
  });

  it("exposes results only", async () => {
    const p = await playerPassport(rpc, ALICE, all);
    const fields = new Set([...Object.keys(p), ...p.recent.flatMap((r) => Object.keys(r)), ...Object.keys(p.firstWin!)]);
    expect([...fields].sort()).toEqual(["account", "at", "draw", "entry", "firstWin", "game", "games", "id", "lost", "opp", "played", "recent", "refunded", "result", "won"]);
  });
});
