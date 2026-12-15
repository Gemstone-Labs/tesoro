// Deterministic pairing simulation: the real queueEntry / quickPlay against an in-memory world, in virtual time.
// Run: pnpm --filter @tesoro/app exec tsx scripts/quick-play-sim.mts
import { QuickPlayWorld, T0 } from "../src/lib/chain/quick-play.fixture";
import { queueEntry } from "../src/lib/chain/queue";
import { quickPlay } from "../src/lib/chain/quick-play";
import type { GameId } from "../src/lib/mock/types";

const GAMES: GameId[] = ["vanguard", "holdem", "trading-duel", "block-puzzle"];
/** How the Players split across Games: popular Games are busy, others thin. */
const WEIGHTS = [0.5, 0.25, 0.15, 0.1];
const ENTRY = 500;
const PATIENCE_S = 120;
const PLAYERS = 400;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

async function run(policy: "single" | "quick", perMinute: number, seed: number) {
  const w = new QuickPlayWorld();
  const rand = rng(seed);
  const openedAt = new Map<string, number>();
  const waits: number[] = [];
  let unpaired = 0;
  let t = 0;
  for (let i = 0; i < PLAYERS; i++) {
    t += -Math.log(1 - rand()) * (60 / perMinute);
    w.now = T0 + t * 1000;
    // Openers who gave up waiting cancel and are refunded.
    for (const [id, at] of [...openedAt]) {
      if (t - at > PATIENCE_S) {
        w.refund(w.entries.get(id)!.opener, id);
        unpaired++;
        openedAt.delete(id);
      }
    }
    const me = `P${i}`;
    let pick = rand();
    let g = 0;
    while (g < GAMES.length - 1 && pick > WEIGHTS[g]) pick -= WEIGHTS[g++];
    const r = policy === "single" ? await queueEntry(w.deps(me, GAMES[g], ENTRY)) : await quickPlay(w.quickGames(me, GAMES, ENTRY));
    if (r.via === "joined") {
      waits.push(0, t - openedAt.get(r.id)!);
      openedAt.delete(r.id);
    } else if (r.via === "opened") openedAt.set(r.id, t);
  }
  unpaired += openedAt.size;
  waits.sort((a, b) => a - b);
  const q = (p: number) => waits[Math.min(waits.length - 1, Math.floor(p * waits.length))];
  const mean = waits.reduce((a, b) => a + b, 0) / waits.length;
  return { mean, p50: q(0.5), p90: q(0.9), unpaired, players: PLAYERS };
}

console.log(`Entry ${ENTRY}, patience ${PATIENCE_S}s, ${PLAYERS} Players, Game split ${WEIGHTS.join("/")} (${GAMES.join(", ")}), seeds 1-5 averaged`);
console.log("Players/min | policy | mean wait s | p50 s | p90 s | gave up (of 400)");
for (const perMinute of [1, 3, 10]) {
  for (const policy of ["single", "quick"] as const) {
    const rows: Awaited<ReturnType<typeof run>>[] = [];
    for (let seed = 1; seed <= 5; seed++) rows.push(await run(policy, perMinute, seed));
    const avg = (k: "mean" | "p50" | "p90" | "unpaired") => rows.reduce((a, r) => a + r[k], 0) / rows.length;
    console.log(`${String(perMinute).padStart(11)} | ${policy.padEnd(6)} | ${avg("mean").toFixed(1).padStart(11)} | ${avg("p50").toFixed(1).padStart(5)} | ${avg("p90").toFixed(1).padStart(5)} | ${avg("unpaired").toFixed(0)}`);
  }
}
