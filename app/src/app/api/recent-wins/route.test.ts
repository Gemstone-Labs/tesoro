import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeMatchRecords } from "@/server/history/events";
import { closeEvents, eventIx } from "@/server/history/fixtures/core-delivery";
import { ingestMatchRecords } from "@/server/history/ingest";
import { matchKeyOf } from "@/server/history/match-key";
import type { Rpc } from "@/server/history/rpc";
import { testDb } from "@/server/history/test-db";

// A fresh in-process Postgres takes several seconds to start when the machine is busy.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : (seed * 7 + i) % 251))).toBase58();
const PROGRAM = { holdem: key(101), vanguard: key(105) } as Record<string, string>;
const UNKNOWN = key(104);
const gameOf = (p: string) => Object.keys(PROGRAM).find((g) => PROGRAM[g] === p) ?? null;
const [ALICE, BOB] = [1, 2].map(key);
const T0 = 1_760_000_000;

// Newest first: 12 Vanguard wins, one win of a program this build does not know, then 10 Hold'em wins.
const SEEDS = [
  ...Array.from({ length: 10 }, (_, i) => ({ n: i + 1, program: PROGRAM.holdem })),
  { n: 11, program: UNKNOWN },
  ...Array.from({ length: 12 }, (_, i) => ({ n: i + 12, program: PROGRAM.vanguard })),
];
const id = (n: number) => matchKeyOf({ opener: ALICE, n: BigInt(n) });

let rpc: Rpc;
let calls: [string, Record<string, unknown>][] = [];
const counted: Rpc = (fn, a) => (calls.push([fn, a]), rpc(fn, a));

beforeAll(async () => {
  ({ rpc } = await testDb());
  for (const s of SEEDS) {
    const at = T0 + s.n * 10;
    const events = closeEvents({ opener: new PublicKey(ALICE), n: BigInt(s.n), game: new PublicKey(s.program), kind: 0, winner: 0, a: new PublicKey(ALICE), b: new PublicKey(BOB), openedAt: at, ts: at + 5 });
    await ingestMatchRecords(rpc, decodeMatchRecords(events.map((e) => eventIx(e.name, e.data))), { gameOf, signature: "sig", slot: 1 });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/server/history/db");
});

async function lobbyTicker(hidden: string) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_HIDDEN_GAMES", hidden);
  vi.stubEnv("NEXT_PUBLIC_SHOW_RAILCAR", "");
  vi.doMock("@/server/history/db", () => ({ supabaseRpc: counted }));
  const { GET } = await import("./route");
  calls = [];
  const res = await GET(new Request("http://localhost/api/recent-wins"));
  return { status: res.status, ids: ((await res.json()) as { id: string }[]).map((w) => w.id), calls: [...calls] };
}

describe("the Lobby ticker (/api/recent-wins)", () => {
  it("lists the newest 8 wins of the Games shown here, past hidden Games and unknown programs", async () => {
    const { status, ids, calls } = await lobbyTicker("vanguard");
    expect(status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(["recent_wins", expect.objectContaining({ p_limit: 8 })]);
    expect(ids).toEqual([10, 9, 8, 7, 6, 5, 4, 3].map(id));
  });

  it("lists Vanguard wins where nothing is hidden, never an unknown program", async () => {
    const { ids } = await lobbyTicker("");
    expect(ids).toEqual([23, 22, 21, 20, 19, 18, 17, 16].map(id));
  });
});
