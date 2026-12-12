import type { Rpc } from "./rpc";
/** The history database's client when it is configured, else null. */
export async function configuredRpc(): Promise<Rpc | null> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return (await import("./db")).supabaseRpc;
}
