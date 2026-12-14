import { supabaseRpc } from "@/server/history/db";
import { playerPassport } from "@/server/history/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A Player's Passport: settled results only, derived from the Match history. Public, read-only. */
export async function GET(_req: Request, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  if (!ACCOUNT.test(account)) return Response.json({ error: "Not an Account key." }, { status: 400 });
  try {
    return Response.json(await playerPassport(supabaseRpc, account), { headers: { "cache-control": "public, s-maxage=10, stale-while-revalidate=60" } });
  } catch (e) {
    console.error("player passport", e);
    return Response.json({ error: "Match history is not available." }, { status: 503 });
  }
}
