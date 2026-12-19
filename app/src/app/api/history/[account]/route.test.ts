import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeMatchRecords } from "@/server/history/events";
import { closeEvents, eventIx } from "@/server/history/fixtures/core-delivery";
import { ingestMatchRecords } from "@/server/history/ingest";
import { matchKeyOf } from "@/server/history/match-key";
import type { Rpc } from "@/server/history/rpc";
import { testDb } from "@/server/history/test-db";

// A fresh in-process Postgres takes several seconds to start when the machine is busy.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 300_000 });

const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : (seed * 7 + i) % 251))).toBase58();
const PROGRAM = { holdem: key(101), "block-puzzle": key(102), "trading-duel": key(103), vanguard: key(105) } as Record<string, string>;
const UNKNOWN = key(104);
const gameOf = (p: string) => Object.keys(PROGRAM).find((g) => PROGRAM[g] === p) ?? null;
const [ALICE, BOB] = [1, 2].map(key);
const ROTATION = ["holdem", "block-puzzle", "trading-duel"];
const T0 = 1_760_000_000;

/** 450 Matches of ALICE's, one party row each: every fifth a Vanguard Match, one of a program this build does not know. */
const SEEDS = Array.from({ length: 450 }, (_, i) => ({
  n: i + 1,
  at: T0 + i * 10,
  program: i === 7 ? UNKNOWN : PROGRAM[i % 5 === 0 ? "vanguard" : ROTATION[i % 3]],
  vanguard: i % 5 === 0,
}));
const newestFirst = (seeds: typeof SEEDS) => [...seeds].sort((a, b) => b.at - a.at).map((s) => matchKeyOf({ opener: ALICE, n: BigInt(s.n) }));

let rpc: Rpc;
let calls: string[] = [];
const counted: Rpc = (fn, a) => (calls.push(fn), rpc(fn, a));

beforeAll(async () => {
  ({ rpc } = await testDb());
  for (const s of SEEDS) {
    const events = closeEvents({ opener: new PublicKey(ALICE), n: BigInt(s.n), game: new PublicKey(s.program), kind: 0, winner: s.n % 2 ? 0 : 1, a: new PublicKey(ALICE), b: new PublicKey(BOB), openedAt: s.at, ts: s.at + 5 });
    await ingestMatchRecords(rpc, decodeMatchRecords(events.map((e) => eventIx(e.name, e.data))), { gameOf, signature: "sig", slot: 1 });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/server/history/db");
});

/** The route as a build with these Games hidden serves it, reading the seeded history through the counting rpc. */
async function allHistory(hidden: string, query = "") {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_HIDDEN_GAMES", hidden);
  vi.doMock("@/server/history/db", () => ({ supabaseRpc: counted }));
  const { GET } = await import("./route");
  calls = [];
  const res = await GET(new Request(`http://localhost/api/history/${ALICE}?all=1${query}`), { params: Promise.resolve({ account: ALICE }) });
  return { status: res.status, body: (await res.json()) as { rows: { id: string; game: string }[]; page: number; pages: number; total: number }, historyCalls: calls.filter((c) => c === "history_page").length };
}

describe("an Account's whole history (?all=1)", () => {
  it("reads it with one history_page call where Vanguard is hidden, newest first, without Vanguard", async () => {
    const { status, body, historyCalls } = await allHistory("vanguard");
    expect(status).toBe(200);
    expect(historyCalls).toBe(1);
    expect(body.rows.map((r) => r.id)).toEqual(newestFirst(SEEDS.filter((s) => !s.vanguard)));
    expect(body).toMatchObject({ page: 1, pages: 1, total: 360 });
  });

  it("reads every shown Game for an empty ?game=", async () => {
    const { body } = await allHistory("vanguard", "&game=");
    expect(body.total).toBe(360);
  });

  it("reads it with one history_page call where nothing is hidden, every Match newest first", async () => {
    const { body, historyCalls } = await allHistory("");
    expect(historyCalls).toBe(1);
    expect(body.rows.map((r) => r.id)).toEqual(newestFirst(SEEDS));
    expect(body).toMatchObject({ page: 1, pages: 1, total: 450 });
  });
});
