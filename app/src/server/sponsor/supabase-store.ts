import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { UsageStore } from "./store";
import { completionStore } from "./completion";

let client: SupabaseClient | undefined;

function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Sponsor storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

const fail = (what: string, error: { message: string } | null) => {
  if (error) throw new Error(`Sponsor ${what} failed: ${error.message}`);
};

async function take(key: string, cost: number, max: number | null, windowMs: number | null): Promise<number> {
  const { data, error } = await db().rpc("sponsor_take", { p_key: key, p_cost: cost, p_max: max, p_window_ms: windowMs });
  fail("counter", error);
  return Number(data);
}

/** Postgres through the service role (migrations 0011_sponsor.sql, 0036_sponsor_held.sql, 0037_sponsor_admit.sql). */
export const supabaseUsageStore: UsageStore = {
  ...completionStore(async (name, args) => {
    const { data, error } = await db().rpc(name, args);
    fail("completion", error);
    return data;
  }),
  async take(key, cost, max, windowMs) {
    return (await take(key, cost, max, windowMs)) >= 0;
  },
  async refund(key, cost) {
    await take(key, -cost, null, null);
  },
  async add(key, cost, windowMs) {
    return take(key, cost, null, windowMs);
  },
  async used(key, windowMs) {
    return take(key, 0, null, windowMs);
  },
  async admit(checks, takes) {
    const { data, error } = await db().rpc("sponsor_admit", {
      p_checks: checks.map((c) => ({ key: c.key, max: c.max, window_ms: c.windowMs, code: c.code })),
      p_takes: takes.map((t) => ({ key: t.key, cost: t.cost, max: t.max, window_ms: t.windowMs, code: t.code })),
    });
    fail("admission", error);
    return (data as string | null) ?? null;
  },
  async held() {
    const { data, error } = await db().rpc("sponsor_held");
    fail("held", error);
    return BigInt(data as number | string);
  },
};
