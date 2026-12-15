// Time to pairing, Quick play against a single Game: the real queueEntry / quickPlay against the in-memory world, in virtual time.
// Prints its table: pnpm --filter @tesoro/app exec vitest run src/lib/chain/quick-play.sim.test.ts
import { describe, expect, it } from "vitest";
import type { GameId } from "@/lib/mock/types";
import { queueEntry } from "./queue";
import { quickPlay } from "./quick-play";
import { QuickPlayWorld, T0 } from "./quick-play.fixture";

const GAMES: GameId[] = ["vanguard", "holdem", "trading-duel", "block-puzzle"];
/** How the Players' favourite Games split: popular Games are busy, others thin. */
const WEIGHTS = [0.5, 0.25, 0.15, 0.1];
const ENTRY = 5;
const PATIENCE_S = 120;
const PLAYERS = 400;
const SEEDS = [1, 2, 3, 4, 5];

type Policy = "single" | "quick-2" | "quick-all";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

interface Row {
  mean: number;
  p50: number;
  p90: number;
  gaveUp: number;
}

/**
 * Players arrive one at a time (Poisson, `perMinute`), each with a favourite Game. "single" enters the Queue of the favourite only,
 * "quick-2" Quick plays the favourite plus the next Game in the list, "quick-all" Quick plays all four. An opener nobody joins within
 * PATIENCE_S cancels and is refunded. Wait = seconds from tapping to having an opponent (0 for a joiner).
 */
async function run(policy: Policy, perMinute: number, seed: number): Promise<Row> {
  const w = new QuickPlayWorld();
  const rand = rng(seed);
  const openedAt = new Map<string, number>();
  const waits: number[] = [];
  let gaveUp = 0;
  let t = 0;
  for (let i = 0; i < PLAYERS; i++) {
    t += -Math.log(1 - rand()) * (60 / perMinute);
    w.now = T0 + t * 1000;
    for (const [id, at] of [...openedAt]) {
      if (t - at > PATIENCE_S) {
        w.refund(w.entries.get(id)!.opener, id);
        gaveUp++;
        openedAt.delete(id);
      }
    }
    const me = `P${i}`;
    let pick = rand();
    let fav = 0;
    while (fav < GAMES.length - 1 && pick > WEIGHTS[fav]) pick -= WEIGHTS[fav++];
    const chosen = policy === "quick-all" ? GAMES : policy === "quick-2" ? GAMES.filter((_, g) => g === fav || g === (fav + 1) % GAMES.length) : [GAMES[fav]];
    const r = policy === "single" ? await queueEntry(w.deps(me, GAMES[fav], ENTRY)) : await quickPlay(w.quickGames(me, chosen, ENTRY));
    if (r.via === "joined") {
      waits.push(0, t - openedAt.get(r.id)!);
      openedAt.delete(r.id);
    } else if (r.via === "opened") openedAt.set(r.id, t);
    expect(r.via).not.toBe("existing");
  }
  gaveUp += openedAt.size;
  waits.sort((a, b) => a - b);
  const q = (p: number) => waits[Math.min(waits.length - 1, Math.floor(p * waits.length))] ?? 0;
  return { mean: waits.reduce((a, b) => a + b, 0) / Math.max(1, waits.length), p50: q(0.5), p90: q(0.9), gaveUp };
}

async function average(policy: Policy, perMinute: number): Promise<Row> {
  const rows: Row[] = [];
  for (const seed of SEEDS) rows.push(await run(policy, perMinute, seed));
  const avg = (k: keyof Row) => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  return { mean: avg("mean"), p50: avg("p50"), p90: avg("p90"), gaveUp: avg("gaveUp") };
}

describe("Quick play against a single Game, repeatable traffic", () => {
  it("pairs faster and leaves fewer Players unpaired at every arrival rate", async () => {
    const lines = [
      `Entry ${ENTRY}, patience ${PATIENCE_S}s, ${PLAYERS} Players, favourite Game split ${WEIGHTS.join("/")} (${GAMES.join(", ")}), seeds ${SEEDS.join(",")} averaged`,
      "Players/min | policy    | mean wait s | p50 s | p90 s | gave up (of 400)",
    ];
    for (const perMinute of [1, 3, 10]) {
      const table = {} as Record<Policy, Row>;
      for (const policy of ["single", "quick-2", "quick-all"] as const) {
        const r = (table[policy] = await average(policy, perMinute));
        lines.push(`${String(perMinute).padStart(11)} | ${policy.padEnd(9)} | ${r.mean.toFixed(1).padStart(11)} | ${r.p50.toFixed(1).padStart(5)} | ${r.p90.toFixed(1).padStart(5)} | ${r.gaveUp.toFixed(0)}`);
      }
      expect(table["quick-all"].mean).toBeLessThan(table.single.mean);
      expect(table["quick-all"].gaveUp).toBeLessThan(table.single.gaveUp);
      expect(table["quick-2"].gaveUp).toBeLessThanOrEqual(table.single.gaveUp);
    }
    console.log(lines.join("\n"));
  });

  it("is repeatable: the same seed gives the same numbers", async () => {
    expect(await run("quick-all", 3, 7)).toEqual(await run("quick-all", 3, 7));
  });
});
