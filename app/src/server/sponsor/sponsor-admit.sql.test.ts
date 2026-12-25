/**
 * An admission's limits in one call (migration 0037): `policy.admit` through the Postgres store must answer exactly as through the
 * memory store, and a refusal rolls back takes but keeps check window resets.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PublicKey } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { admit as send, DEFAULT_LIMITS, quotaOf, recordCycle, recordFailure, type Limits } from "./policy";
import type { Plan } from "./rules";
import { MemoryUsageStore, type UsageStore } from "./store";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock("server-only", () => ({}));

let db: PGlite;
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      const names = Object.keys(args);
      const call = names.map((k, i) => `${k} => $${i + 1}`).join(", ");
      const values = names.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
      try {
        return { data: (await db.query<{ r: unknown }>(`select public.${fn}(${call}) as r`, values)).rows[0].r, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  }),
}));

const migration = (f: string) => readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8");
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  process.env.SUPABASE_URL = "http://pglite.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  await db?.close();
  db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role;");
  for (const f of ["0011_sponsor", "0037_sponsor_admit"]) await db.exec(migration(f));
});

const pairOf = (n: number) => new PublicKey(Buffer.alloc(32, n));
const plan = (o: { pair?: PublicKey; sunk?: bigint } = {}) => ({ class: "admission", names: [], pair: o.pair ?? null, spend: { refundable: 0n, sunk: o.sunk ?? 0n } }) as unknown as Plan;
let sent = 0;
/** Sends a transaction of its own for `p`. */
const admit = (store: UsageStore, limits: Limits, p: Plan, player: string, now: number, signature = `tx${sent++}`) => send(store, limits, quotaOf(p, 0n)!, player, signature, now);
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
const sqlStore = async (): Promise<UsageStore> => (await import("./supabase-store")).supabaseUsageStore;
async function counters(store: UsageStore, keys: string[]) {
  return Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await store.used(k, DAY, 0)] as const)));
}

/**
 * Each step is one admission, or a failure or cycle the Player had. All in one day: Postgres counts windows by its own clock
 * (window resets are sponsor_take's, covered in sponsor-take.sql.test.ts).
 */
type Step = { player: string; plan?: Parameters<typeof plan>[0]; fail?: true; cycle?: true };
async function run(store: UsageStore, limits: Limits, steps: Step[]) {
  const out: string[] = [];
  for (const s of steps) {
    const at = 0;
    if (s.fail) await recordFailure(store, s.player, at);
    else if (s.cycle) await recordCycle(store, s.player, at);
    else out.push(await outcome(admit(store, limits, plan(s.plan), s.player, at)));
  }
  return out;
}

const L = (over: Partial<Limits>): Limits => ({ ...DEFAULT_LIMITS, ...over });
const SCENARIOS: [string, Limits, Step[], string[]][] = [
  ["per Account per day", L({ accountPerDay: 2 }), [{ player: "a" }, { player: "a" }, { player: "a" }, { player: "b" }], ["acct:a", "acct:b", "global"]],
  ["per pair", L({ pairPerDay: 1 }), [{ player: "a", plan: { pair: pairOf(1) } }, { player: "b", plan: { pair: pairOf(1) } }, { player: "b", plan: { pair: pairOf(2) } }], ["acct:a", "acct:b", `pair:${pairOf(1).toBase58()}`, "global"]],
  ["across all Accounts", L({ globalPerDay: 2 }), [{ player: "a" }, { player: "b" }, { player: "c" }], ["acct:a", "acct:b", "acct:c", "global"]],
  ["what an Account costs for good", L({ accountSunkPerDay: 10 }), [{ player: "a", plan: { sunk: 6n } }, { player: "a", plan: { sunk: 5n } }, { player: "a", plan: { sunk: 4n } }], ["acct:a", "sunk:a", "global"]],
  ["failures and cycles stop admissions", L({ failuresPerDay: 2, cyclesPerDay: 1 }), [{ player: "a", fail: true }, { player: "a", fail: true }, { player: "a" }, { player: "b", cycle: true }, { player: "b" }, { player: "c" }], ["acct:a", "acct:b", "acct:c", "global"]],
  ["a refusal late in the line takes nothing earlier", L({ globalPerDay: 1, pairPerDay: 5 }), [{ player: "a", plan: { pair: pairOf(3), sunk: 2n } }, { player: "b", plan: { pair: pairOf(3), sunk: 2n } }], ["acct:a", "acct:b", "sunk:b", `pair:${pairOf(3).toBase58()}`, "global"]],
];

describe("sponsor_admit (migration 0037)", () => {
  it("keeps the expired check window reset when a later take refuses", async () => {
    const memory = new MemoryUsageStore();
    const sql = await sqlStore();
    const check = { key: "fail:a", max: 2, windowMs: DAY, code: "fail" };
    const take = { ...check, key: "global", cost: 1, max: 0, code: "full" };
    for (const store of [memory, sql]) await store.add(check.key, 1, DAY, 0);
    await db.exec("update public.sponsor_usage set window_start = now() - interval '2 days'");
    for (const store of [memory, sql]) expect(await store.admit([check], [take], 2 * DAY)).toBe("full");
    // sponsor_take(key, 0, null, window) runs outside the takes' rollback block.
    const row = await db.query("select used::int, window_start between now() - interval '1 minute' and now() as fresh from public.sponsor_usage where key = 'fail:a'");
    expect(row.rows).toEqual([{ used: 0, fresh: true }]);
    // A longer window would expose the old count if the reset only happened on read.
    expect(await memory.used(check.key, 3 * DAY, 2 * DAY)).toBe(await sql.used(check.key, 3 * DAY, 2 * DAY));
  });

  it.each(SCENARIOS)("answers as the memory store: %s", async (_, limits, steps, keys) => {
    const memory = new MemoryUsageStore();
    const sql = await sqlStore();
    const expected = await run(memory, limits, steps);
    expect(await run(sql, limits, steps)).toEqual(expected);
    expect(expected.some((o) => o !== "ok")).toBe(true);
    const read = (store: UsageStore) => Promise.all(keys.map((k) => store.used(k, DAY, 0)));
    expect(await read(sql)).toEqual(await read(memory));
  });

  it("a refusal leaves every counter as it was, with the same code and message as before", async () => {
    const sql = await sqlStore();
    const limits = L({ globalPerDay: 1 });
    await admit(sql, limits, plan({ pair: pairOf(4), sunk: 3n }), "a", 0);
    const keys = ["acct:b", `pair:${pairOf(4).toBase58()}`, "sunk:b", "global"];
    const before = await counters(sql, keys);
    expect(await outcome(admit(sql, limits, plan({ pair: pairOf(4), sunk: 3n }), "b", 1))).toBe("global-limit: Free transactions are paused for today.");
    expect(await counters(sql, keys)).toEqual(before);
  });

  it("two admissions on the same pair at once: one is admitted, the other takes nothing", async () => {
    // PGlite runs one statement at a time, so this shows the outcome of a race, not the lock order itself.
    const sql = await sqlStore();
    const limits = L({ pairPerDay: 1 });
    const results = await Promise.all(["a", "b"].map((p) => outcome(admit(sql, limits, plan({ pair: pairOf(5) }), p, 0))));
    expect(results.sort()).toEqual(["ok", "pair-limit: These two Accounts have played enough Matches today."]);
    const loser = results[0] === "ok" ? "b" : "a";
    expect(await counters(sql, [`acct:${loser}`, `pair:${pairOf(5).toBase58()}`, "global"])).toEqual({ [`acct:${loser}`]: 0, [`pair:${pairOf(5).toBase58()}`]: 1, global: 1 });
  });

  it("locks the shared day counter last", async () => {
    const calls: string[] = [];
    const memory = new MemoryUsageStore();
    const store: UsageStore = Object.assign(Object.create(memory), {
      admit: async (...a: Parameters<UsageStore["admit"]>) => (calls.push(...a[1].map((t) => t.key.split(":")[0])), memory.admit(...a)),
    });
    await admit(store, DEFAULT_LIMITS, plan({ pair: pairOf(6), sunk: 1n }), "a", 0);
    expect(calls).toEqual(["sent", "acct", "pair", "sunk", "global"]);
  });

  it("a copy of a sent transaction takes nothing, and its quota goes back only while no copy is on its way", async () => {
    const answers = [];
    for (const store of [new MemoryUsageStore(), await sqlStore()]) {
      const p = plan({ pair: pairOf(7), sunk: 3n });
      const keys = ["acct:a", `pair:${pairOf(7).toBase58()}`, "sunk:a", "global"];
      const seen: unknown[] = [];
      const alone = await admit(store, DEFAULT_LIMITS, p, "a", 0, "alone");
      seen.push(await counters(store, keys));
      await alone.undo();
      seen.push(await counters(store, keys));
      seen.push(await outcome(admit(store, DEFAULT_LIMITS, p, "a", 0, "alone")));
      const copied = await admit(store, DEFAULT_LIMITS, p, "a", 0, "copied");
      await (await admit(store, DEFAULT_LIMITS, p, "a", 0, "copied")).undo();
      await copied.undo();
      seen.push(await counters(store, keys));
      answers.push(seen);
    }
    const [memory, sql] = answers;
    expect(sql).toEqual(memory);
    const pair = `pair:${pairOf(7).toBase58()}`;
    const one = { "acct:a": 1, [pair]: 1, "sunk:a": 3, global: 1 };
    expect(memory).toEqual([one, { "acct:a": 0, [pair]: 0, "sunk:a": 0, global: 0 }, "rebuild: That transaction did not go through. Try again.", one]);
  });

  it("is open to the server role only", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await expect(db.query("select public.sponsor_admit('[]', '[]')")).rejects.toThrow();
      await db.exec("reset role");
    }
  });
});
