import { MemoryQuickPlayStore, type QuickPlayStore } from "./store";
import { supabaseQuickPlayStore } from "./supabase-store";

const shared = globalThis as { tesoroQuickPlayMemory?: MemoryQuickPlayStore };

/** Supabase when it is configured; in local dev without it, one in-memory store per server process. */
export function quickPlayStore(env: Record<string, string | undefined> = process.env): QuickPlayStore {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) return supabaseQuickPlayStore;
  if (env.NODE_ENV === "production") throw new Error("Quick play storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  return (shared.tesoroQuickPlayMemory ??= new MemoryQuickPlayStore());
}
