import { purchasesClosed } from "@/server/sponsor/purchases-switch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Whether buying Gemas is stopped. Like `../entries` it reads the switch and nothing else, so it answers whenever the app's
 * server does: a page buys nothing without this answer.
 */
export function GET() {
  return Response.json({ closed: purchasesClosed() }, { headers: { "cache-control": "no-store" } });
}
