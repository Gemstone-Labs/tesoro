/**
 * The held total comes from the database's own sum (migration 0036). PostgREST caps a plain select at the project's max-rows
 * (Supabase default 1,000), so summing the rows in JavaScript under-counts once the holds pass the cap.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock("server-only", () => ({}));

let db: PGlite;
const MAX_ROWS = 1_000;

// The Supabase client as PostgREST answers it: rpc runs the function, a table select returns at most MAX_ROWS rows.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      const names = Object.keys(args);
      const call = names.map((k, i) => `${k} => $${i + 1}`).join(", ");
      const res = await db.query<{ r: unknown }>(`select public.${fn}(${call}) as r`, names.map((k) => args[k]));
      return { data: res.rows[0].r, error: null };
    },
    from: (table: string) => ({
      select: async (cols: string) => ({ data: (await db.query(`select ${cols} from public.${table} limit ${MAX_ROWS}`)).rows, error: null }),
    }),
  }),
}));

const migration = (f: string) => readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8");

beforeAll(async () => {
  process.env.SUPABASE_URL = "http://pglite.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role;");
  for (const f of ["0011_sponsor", "0017_sponsor_completion", "0019_sponsor_closure_seeds", "0036_sponsor_held"]) await db.exec(migration(f));
});
afterAll(async () => {
  await db?.close();
});

describe("sponsor_held (migration 0036)", () => {
  it("is 0 with no holds", async () => {
    const { supabaseUsageStore } = await import("./supabase-store");
    expect(await supabaseUsageStore.held()).toBe(0n);
  });

  it("sums every hold, past PostgREST's row cap", async () => {
    await db.exec(`insert into public.sponsor_hold(key, lamports) select 'h' || i, 300000 from generate_series(1, ${MAX_ROWS + 500}) i`);
    const { supabaseUsageStore } = await import("./supabase-store");
    expect(await supabaseUsageStore.held()).toBe(BigInt(MAX_ROWS + 500) * 300_000n);
  });

  it("is open to the server role only", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await expect(db.query("select public.sponsor_held()")).rejects.toThrow();
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    await expect(db.query("select public.sponsor_held()")).resolves.toBeTruthy();
    await db.exec("reset role");
  });
});
