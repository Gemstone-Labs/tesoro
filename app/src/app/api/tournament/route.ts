import { getTournamentView } from "@/server/tournament/view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The current Tournament (live prizes, Pool, Rollover, times) and the last drawn ones with every prize. Public, read-only. */
export async function GET() {
  try {
    return Response.json(await getTournamentView(), { headers: { "cache-control": "public, max-age=15" } });
  } catch (e) {
    console.error("tournament view", e);
    return Response.json({ error: "The Tournament can't be read right now.", code: "error" }, { status: 503 });
  }
}
