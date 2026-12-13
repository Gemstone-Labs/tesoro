import { PublicKey } from "@solana/web3.js";
import { vi, beforeAll, describe, expect, it } from "vitest";
import { historyPage } from "@/lib/chain/history";
import { topScores } from "@/lib/chain/settled";
import { decodeMatchRecords, type InnerInstruction } from "./events";
import { CORE, closeEvents, eventData, eventIx } from "./fixtures/core-delivery";
import { ingestMatchRecords, type IngestContext } from "./ingest";
import { matchKeyOf, parseMatchKey } from "./match-key";
import { accountHistory, matchPage, playerForms, recentWins, tournamentWins, winCard } from "./reads";
import { testDb } from "./test-db";
import type { Rpc } from "./rpc";

// A fresh in-process Postgres takes several seconds to start when the machine is busy.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : (seed * 7 + i) % 251))).toBase58();
const GAME = { holdem: key(101), bp: key(102), td: key(103), unknown: key(104) };
const gameOf = (p: string) => (p === GAME.holdem ? "holdem" : p === GAME.bp ? "block-puzzle" : p === GAME.td ? "trading-duel" : null);
const [ALICE, BOB, DANA] = [1, 2, 4].map(key);
const pk = (s: string) => new PublicKey(s);

/** One paid-entry Match as the history sees it. `entry` is whole Gemas (1, 5 or 10). */
interface Seed {
  opener: string;
  n: number;
  game: string;
  entry: number;
  at: number;
  a: string;
  b: string | null;
  /** 0 win, 1 no-show, 2 draw, 3 cancelled, 6 refunded by the Game. */
  kind?: number;
  winner?: 0 | 1;
  private?: boolean;
  asset?: number;
  tournament?: number;
}

/** The core events of the Match's close, as event-CPIs (MatchClosed, then MatchWon after a win). */
function instructionsFor(s: Seed): InnerInstruction[] {
  const events = closeEvents({
    opener: pk(s.opener), n: BigInt(s.n), game: pk(s.game), kind: s.kind ?? 0, winner: (s.kind ?? 0) === 0 ? s.winner : undefined,
    entry: BigInt(s.entry) * 1_000_000n, private: s.private, a: pk(s.a), b: s.b ? pk(s.b) : null, tournament: BigInt(s.tournament ?? 1), openedAt: s.at, ts: s.at + 600,
  });
  // The asset rides on both events; closeEvents writes 0.
  return events.map((e) => eventIx(e.name, { ...e.data, asset: s.asset ?? 0 }));
}

/** What the Match did to `who`'s Gemas: a public win burns both entries (the winner earns TXP), a private win moves the loser's entry. */
function deltaOf(s: Seed, who: string): number {
  const kind = s.kind ?? 0;
  if (kind !== 0) return 0;
  const won = (s.winner === 0 ? s.a : s.b) === who;
  return won && s.private ? s.entry : -s.entry;
}

const T0 = 1_760_000_000;
const ctx = (extra: Partial<IngestContext> = {}): IngestContext => ({ gameOf, signature: "sig", slot: 9, ...extra });

describe("Match history from core events", () => {
  let rpc: Rpc;
  const keyOf = (opener: string, n: number) => matchKeyOf({ opener, n: BigInt(n) });

  // 25 Matches for ALICE (opener or joiner), every fourth one private; a Block Burst one with scores, a draw, a refund.
  const seeds: Seed[] = [];
  const detail: Record<string, { scores?: [number, number] }> = {};

  beforeAll(async () => {
    ({ rpc } = await testDb());
    for (let i = 0; i < 25; i++) {
      const aliceOpens = i % 2 === 0;
      const aliceWins = i % 3 !== 0;
      seeds.push({
        opener: aliceOpens ? ALICE : BOB, n: i + 1, game: i % 5 === 0 ? GAME.bp : GAME.holdem, entry: 5, at: T0 + i * 1000,
        a: aliceOpens ? ALICE : BOB, b: aliceOpens ? BOB : ALICE, winner: (aliceOpens === aliceWins ? 0 : 1) as 0 | 1, private: i % 4 === 0,
      });
    }
    // DANA beats ALICE in a $10 private Challenge.
    seeds.push({ opener: DANA, n: 1, game: GAME.holdem, entry: 10, at: T0 + 31_000, a: DANA, b: ALICE, winner: 0, private: true });
    // Trading Duel with an asset, Block Burst with scores, a draw and a cancelled (never joined) Match.
    seeds.push({ opener: ALICE, n: 100, game: GAME.td, entry: 5, at: T0 + 32_000, a: ALICE, b: BOB, winner: 0, asset: 2, private: true });
    seeds.push({ opener: BOB, n: 101, game: GAME.bp, entry: 5, at: T0 + 33_000, a: BOB, b: ALICE, winner: 1 });
    detail[keyOf(BOB, 101)] = { scores: [310, 480] };
    seeds.push({ opener: ALICE, n: 102, game: GAME.holdem, entry: 5, at: T0 + 34_000, a: ALICE, b: BOB, kind: 2 });
    seeds.push({ opener: ALICE, n: 103, game: GAME.holdem, entry: 5, at: T0 + 35_000, a: ALICE, b: null, kind: 3 });
    // The settle record not ingested yet: the Match page shows it settling.
    seeds.push({ opener: ALICE, n: 104, game: GAME.holdem, entry: 5, at: T0 + 36_000, a: ALICE, b: BOB, winner: 0 });

    for (const s of seeds) {
      let recs = decodeMatchRecords(instructionsFor(s));
      if (s.n === 104 && s.opener === ALICE) recs = recs.filter((r) => r.type !== "settled");
      await ingestMatchRecords(rpc, recs, ctx({ detail: (k) => detail[k] }));
    }
  }, 120_000);

  it("decodes only events core itself emitted", () => {
    const [closed] = closeEvents({ opener: pk(ALICE), n: 1n, game: pk(GAME.holdem), kind: 0, winner: 0, a: pk(ALICE), b: pk(BOB) });
    const forged = [eventIx(closed.name, closed.data, key(77)), { programId: CORE.toBase58(), accounts: [key(78)], data: eventData(closed.name, closed.data) }];
    expect(decodeMatchRecords(forged)).toEqual([]);
    expect(decodeMatchRecords(instructionsFor(seeds[1])).map((r) => r.type)).toEqual(["start", "settled", "won"]);
  });

  it("returns the history pages with each Match's result and what it did to the Player's Gemas", async () => {
    const page1 = await accountHistory(rpc, ALICE, 1);
    expect(page1.total).toBe(25 + 1 + 1 + 1 + 1 + 1); // 104 is unfinished; the cancelled Match (no joiner) is a refund
    const expected = seeds
      .filter((s) => !(s.opener === ALICE && s.n === 104) && (s.a === ALICE || s.b === ALICE))
      .map((s) => {
        const won = s.kind === 3 || s.kind === 2 ? null : (s.winner === 0 ? s.a : s.b) === ALICE;
        return { id: keyOf(s.opener, s.n), at: s.at * 1000, result: s.kind === 2 ? "draw" : s.kind === 3 ? "refunded" : won ? "won" : "lost", delta: deltaOf(s, ALICE) };
      })
      .sort((a, b) => b.at - a.at);
    const paged = historyPage(expected, 1);
    expect(page1.pages).toBe(paged.pages);
    expect(page1.rows.map((r) => ({ id: r.id, at: r.at, result: r.result, delta: r.delta }))).toEqual(paged.rows);
    const last = await accountHistory(rpc, ALICE, 99);
    expect(last.page).toBe(last.pages);
    expect(last.rows.map((r) => r.id)).toEqual(historyPage(expected, 99).rows.map((r) => r.id));
  });

  it("a public win costs the winner the entry too, and earns 100 TXP per Gema; a private win takes the loser's entry", async () => {
    const all = (await accountHistory(rpc, ALICE, 1, 100)).rows;
    expect(all.find((r) => r.id === keyOf(BOB, 101))).toMatchObject({ result: "won", delta: -5 });
    expect(await matchPage(rpc, { opener: BOB, n: 101n })).toMatchObject({ points: 500, season: 1 });
    expect(all.find((r) => r.id === keyOf(ALICE, 100))).toMatchObject({ result: "won", delta: 5 });
    expect(all.find((r) => r.id === keyOf(DANA, 1))).toMatchObject({ result: "lost", delta: -10 });
  });

  it("scores flip to the viewer's side, asset shows for Trading Duel only, and the opponent is named", async () => {
    const all = (await accountHistory(rpc, ALICE, 1, 100)).rows;
    const bp = all.find((r) => r.id === keyOf(BOB, 101))!;
    expect(bp.scores).toEqual([480, 310]); // ALICE was side 1 and won
    expect(bp.opp).toBe(BOB);
    expect(bp.result).toBe("won");
    expect(all.find((r) => r.id === keyOf(ALICE, 100))!.asset).toBe(2);
    expect(all.find((r) => r.id === keyOf(ALICE, 1))!.asset).toBeNull();
  });

  it("is idempotent and order independent", async () => {
    const { rpc: fresh } = await testDb();
    const s = seeds[1];
    const recs = decodeMatchRecords(instructionsFor(s));
    expect(await ingestMatchRecords(fresh, [...recs].reverse(), ctx())).toBe(recs.length);
    expect(await ingestMatchRecords(fresh, recs, ctx())).toBe(0);
    const id = parseMatchKey(keyOf(s.opener, s.n))!;
    const page = await matchPage(fresh, id);
    expect(page).toMatchObject({ status: "settled", kind: 0, chunks: 0, winner: s.winner === 0 ? s.a : s.b, points: 500, season: 1 });
    // The settle record alone, before the start, never makes a Match visible.
    const only = decodeMatchRecords(instructionsFor(seeds[2])).filter((r) => r.type === "settled");
    await ingestMatchRecords(fresh, only, ctx());
    expect(await matchPage(fresh, parseMatchKey(keyOf(seeds[2].opener, seeds[2].n))!)).toBeNull();
  });

  it("serves the Match page, with a Match whose settle record is missing shown as settling", async () => {
    const done = await matchPage(rpc, { opener: BOB, n: 101n });
    expect(done).toMatchObject({ id: keyOf(BOB, 101), game: "block-puzzle", entry: 5, status: "settled", scores: [310, 480], winnerSide: 1, openedAt: (T0 + 33_000) * 1000 });
    expect(done!.sides[1]).toEqual({ player: ALICE, funder: ALICE });
    expect(done!.parties.map((p) => p.account)).toEqual([BOB, ALICE]);
    const running = await matchPage(rpc, { opener: ALICE, n: 104n });
    expect(running).toMatchObject({ status: "settling" });
    expect(await matchPage(rpc, { opener: ALICE, n: 99999n })).toBeNull();
  });

  it("serves the win card only for a settled Match with a winner: TXP for a public win, the loser's entry for a private one", async () => {
    expect(await winCard(rpc, { opener: BOB, n: 101n })).toEqual({ id: keyOf(BOB, 101), game: "block-puzzle", entry: 5, winner: ALICE, gemas: 0, txp: 500 });
    expect(await winCard(rpc, { opener: ALICE, n: 100n })).toEqual({ id: keyOf(ALICE, 100), game: "trading-duel", entry: 5, winner: ALICE, gemas: 5, txp: 0 });
    expect(await winCard(rpc, { opener: ALICE, n: 102n })).toBeNull(); // draw
    expect(await winCard(rpc, { opener: ALICE, n: 103n })).toBeNull(); // cancelled
    expect(await winCard(rpc, { opener: ALICE, n: 104n })).toBeNull(); // not settled
  });

  it("serves recent wins like the Lobby ticker (winner, what they took, scores of the winner first)", async () => {
    const wins = await recentWins(rpc, { limit: 3 });
    expect(wins.map((w) => w.id)).toEqual([keyOf(BOB, 101), keyOf(ALICE, 100), keyOf(DANA, 1)]);
    expect(wins[0]).toMatchObject({ winner: ALICE, payout: 0, txp: 500, scores: [480, 310], game: "block-puzzle", at: (T0 + 33_000) * 1000 });
    expect(wins[1]).toMatchObject({ winner: ALICE, payout: 10, txp: 0 });
    expect(wins[2]).toMatchObject({ winner: DANA, payout: 20, txp: 0 });
    const bp = await recentWins(rpc, { game: "block-puzzle", limit: 50 });
    expect(bp.every((w) => w.game === "block-puzzle")).toBe(true);
    expect(topScores(bp.map((w) => ({ ...w, id: "x-0", game: "block-puzzle" as const })), 1)).toEqual([[ALICE, 480]]);
    const recent = await recentWins(rpc, { since: (T0 + 31_000) * 1000, limit: 50 });
    expect(recent.map((w) => w.id).sort()).toEqual([keyOf(DANA, 1), keyOf(BOB, 101), keyOf(ALICE, 100)].sort());
    expect(recent.every((w) => w.at >= (T0 + 31_000) * 1000)).toBe(true);
  });

  it("refunds both entries of a no-show in full", async () => {
    const { rpc: fresh } = await testDb();
    await ingestMatchRecords(fresh, decodeMatchRecords(instructionsFor({ opener: ALICE, n: 7, game: GAME.holdem, entry: 5, at: T0, a: ALICE, b: BOB, kind: 1 })), ctx());
    expect((await accountHistory(fresh, ALICE, 1, 10)).rows[0]).toMatchObject({ result: "no-show", delta: 0 });
    expect((await accountHistory(fresh, BOB, 1, 10)).rows[0]).toMatchObject({ result: "no-show", delta: 0 });
  });

  it("serves each Player's record", async () => {
    const forms = await playerForms(rpc, [ALICE, key(99)]);
    const mine = seeds.filter((s) => s.kind === undefined && !(s.opener === ALICE && s.n === 104) && (s.a === ALICE || s.b === ALICE));
    const wins = mine.filter((s) => (s.winner === 0 ? s.a : s.b) === ALICE).length;
    expect(forms.get(ALICE)).toMatchObject({ matches: mine.length, wins });
    expect(forms.get(ALICE)!.pnl).toHaveLength(mine.length);
    expect(forms.has(key(99))).toBe(false);
    expect(await playerForms(rpc, [])).toEqual(new Map());
  });

  it("serves a Tournament's wins, one per public MatchWon (a private win earns no TXP)", async () => {
    const wins = await tournamentWins(rpc, 1);
    expect(wins).toHaveLength(seeds.filter((s) => (s.kind ?? 0) === 0 && !s.private).length);
    expect(wins[0]).toMatchObject({ points: 500, ts: expect.any(Number), loser: expect.any(String) });
    expect(await tournamentWins(rpc, 2)).toEqual([]);
  });
});

describe("Match keys", () => {
  it("round-trips and refuses malformed ids", () => {
    const k = { opener: ALICE, n: 18446744073709551615n };
    expect(parseMatchKey(matchKeyOf(k))).toEqual(k);
    for (const bad of ["", "7", `${ALICE}-`, `${ALICE}-01`, `${ALICE}-18446744073709551616`, `0${ALICE.slice(1)}-1`, `${ALICE}-1x`, `short-1`]) expect(parseMatchKey(bad)).toBeNull();
  });
});

describe("Access", () => {
  it("keeps the tables and functions away from the public roles", async () => {
    const { sql } = await testDb();
    await sql.exec("set role anon");
    await expect(sql.query("select * from public.match_history")).rejects.toThrow(/permission denied/);
    await expect(sql.query("select public.recent_wins(null, null, 5)")).rejects.toThrow(/permission denied/);
    await sql.exec("reset role");
  });
});
