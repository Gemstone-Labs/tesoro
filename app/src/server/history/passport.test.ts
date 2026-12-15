import type { PGlite } from "@electric-sql/pglite";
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
  tournament?: bigint;
}

const records = (s: Seed) =>
  decodeMatchRecords(
    closeEvents({
      opener: pk(s.opener), n: BigInt(s.n), game: pk(s.game), kind: s.kind ?? 0, winner: (s.kind ?? 0) === 0 ? s.winner : undefined,
      entry: 5_000_000n, private: s.private, a: pk(s.a), b: s.b ? pk(s.b) : null, tournament: s.tournament ?? 1n, openedAt: s.at, ts: s.at + 600,
    }).map((e) => eventIx(e.name, { ...e.data, asset: 0 })),
  );
const ingest = (rpc: Rpc, s: Seed) => ingestMatchRecords(rpc, records(s), { gameOf, signature: "sig", slot: 9 });
const all = () => true;

describe("Player Passport", () => {
  let rpc: Rpc;
  let sql: PGlite;
  beforeAll(async () => {
    ({ rpc, sql } = await testDb());
  });

  /** A settled Railcar ride as the history stores it: one party per rider, a place counts as won. */
  const ride = async (n: number, at: number, riders: [string, "won" | "lost" | "refunded"][]) => {
    await sql.query(`insert into public.match_history (opener, n, game, entry, opened_at, kind, status, many_seat) values ($1, $2, 'railcar', 100000000, to_timestamp($3), 0, 'settled', true)`, [DANA, n, at]);
    for (const [i, [who, result]] of riders.entries()) {
      await sql.query(`insert into public.match_parties (opener, n, account, role, side, result, delta) values ($1, $2, $3, 'player', $4, $5, 0)`, [DANA, n, who, i, result]);
    }
  };

  it("is empty for a Player with no settled Match", async () => {
    expect(await playerPassport(rpc, ALICE, all)).toEqual({ account: ALICE, played: 0, won: 0, lost: 0, draw: 0, refunded: 0, games: [], firstWin: null, recent: [] });
  });

  it("counts a loss, a draw, a refund and a no-show without a win or an achievement, and skips a Match nobody joined", async () => {
    await ingest(rpc, { opener: ALICE, n: 1, game: GAME.holdem, at: T0, a: ALICE, b: BOB, winner: 1 });
    await ingest(rpc, { opener: ALICE, n: 2, game: GAME.holdem, at: T0 + 10, a: ALICE, b: BOB, kind: 2 });
    await ingest(rpc, { opener: ALICE, n: 3, game: GAME.holdem, at: T0 + 20, a: ALICE, b: BOB, kind: 1 });
    await ingest(rpc, { opener: ALICE, n: 4, game: GAME.holdem, at: T0 + 30, a: ALICE, b: null, kind: 3 });
    await ingest(rpc, { opener: ALICE, n: 5, game: GAME.holdem, at: T0 + 40, a: ALICE, b: BOB, kind: 6 });
    await ingest(rpc, { opener: ALICE, n: 6, game: GAME.holdem, at: T0 + 50, a: ALICE, b: BOB, kind: 3 });
    const p = await playerPassport(rpc, ALICE, all);
    expect(p).toMatchObject({ played: 2, won: 0, lost: 1, draw: 1, refunded: 3, firstWin: null });
    expect(p.recent.map((r) => r.result)).toEqual(["refunded", "refunded", "refunded", "draw", "lost"]);
  });

  it("records the first win with its opponent and Game, once, however often the history is replayed", async () => {
    const win: Seed = { opener: BOB, n: 10, game: GAME.bp, at: T0 + 100, a: BOB, b: ALICE, winner: 1 };
    await ingest(rpc, win);
    await ingest(rpc, win);
    await ingestMatchRecords(rpc, [...records(win)].reverse(), { gameOf, signature: "sig", slot: 9 });
    await ingest(rpc, { opener: ALICE, n: 11, game: GAME.holdem, at: T0 + 200, a: ALICE, b: DANA, winner: 0, private: true });
    const p = await playerPassport(rpc, ALICE, all);
    expect(p).toMatchObject({ played: 4, won: 2, lost: 1, draw: 1, refunded: 3 });
    expect(p.firstWin).toEqual({ id: matchKeyOf({ opener: BOB, n: 10n }), game: "block-puzzle", opp: BOB, at: (T0 + 100) * 1000 });
    expect(p.games).toEqual([
      { game: "holdem", played: 3, won: 1, lost: 1, draw: 1, refunded: 3 },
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

  it("keeps the record and the first win into a new Tournament", async () => {
    const before = await playerPassport(rpc, ALICE, all);
    await ingest(rpc, { opener: ALICE, n: 20, game: GAME.holdem, at: T0 + 400, a: ALICE, b: BOB, winner: 0, tournament: 2n });
    const p = await playerPassport(rpc, ALICE, all);
    expect(p).toMatchObject({ played: before.played + 1, won: before.won + 1 });
    expect(p.firstWin).toEqual(before.firstWin);
  });

  it("counts a Railcar ride with other riders, without an opponent, and leaves out a ride alone", async () => {
    await ride(30, T0 + 500, [[BOB, "won"], [DANA, "lost"]]);
    await ride(31, T0 + 510, [[BOB, "won"]]);
    await ride(32, T0 + 520, [[BOB, "refunded"], [ALICE, "refunded"]]);
    const p = await playerPassport(rpc, BOB, all);
    expect(p.games.find((g) => g.game === "railcar")).toEqual({ game: "railcar", played: 1, won: 1, lost: 0, draw: 0, refunded: 1 });
    expect(p.recent.filter((r) => r.game === "railcar").map((r) => [r.result, r.opp])).toEqual([["refunded", null], ["won", null]]);
  });

  it("exposes results only", async () => {
    const p = await playerPassport(rpc, ALICE, all);
    const fields = new Set([...Object.keys(p), ...p.recent.flatMap((r) => Object.keys(r)), ...Object.keys(p.firstWin!)]);
    expect([...fields].sort()).toEqual(["account", "at", "draw", "firstWin", "game", "games", "id", "lost", "opp", "played", "recent", "refunded", "result", "won"]);
  });
});
