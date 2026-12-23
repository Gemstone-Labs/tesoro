import { entriesClosed } from "@/server/sponsor/entries-switch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Whether entries are open. It reads the switch and nothing else (no relayer key, no RPC, no database), so it answers
 * whenever the app's server does: a page opens nothing until it has this answer, and a sponsor that is merely unable to
 * pay must not close entries for a Player who pays the fee.
 */
export function GET() {
  return Response.json({ closed: entriesClosed() }, { headers: { "cache-control": "no-store" } });
}
