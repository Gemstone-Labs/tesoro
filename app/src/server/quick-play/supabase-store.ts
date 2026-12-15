import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { QuickPlayStore } from "./store";

let client: SupabaseClient | undefined;

function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Quick play storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

/** Postgres through the service role (migration 0033_quick_play_settings.sql). */
export const supabaseQuickPlayStore: QuickPlayStore = {
  async get(account) {
    const { data, error } = await db().from("quick_play_settings").select("games, entry").eq("account", account).maybeSingle();
    if (error) throw new Error(`Quick play read failed: ${error.message}`);
    return data ? { games: data.games, entry: data.entry } : null;
  },
  async put(account, setting, at) {
    const { error } = await db().from("quick_play_settings").upsert({ account, games: setting.games, entry: setting.entry, updated_at: at }, { onConflict: "account" });
    if (error) throw new Error(`Quick play save failed: ${error.message}`);
  },
};
