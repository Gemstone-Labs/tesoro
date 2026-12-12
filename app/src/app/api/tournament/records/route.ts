import { configuredRpc } from "@/server/history/configured-rpc";
import { sealedRecords } from "@/server/tournament/view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Tournament `n`'s sealed records, for "check the draw" (the history's copy once kept, else the chain's). Public. */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("n") ?? "";
  if (!/^[1-9]\d{0,18}$/.test(raw)) return Response.json({ error: "Which Tournament?", code: "bad-request" }, { status: 400 });
  try {
    const { records, from } = await sealedRecords(BigInt(raw), await configuredRpc());
    const rows = records.map((r) => ({ address: r.address, account: r.account, txp: r.txp.toString(), sealedStart: r.sealedStart.toString(), excluded: r.excluded }));
    return Response.json({ from, records: rows }, { headers: { "cache-control": "public, max-age=60" } });
  } catch (e) {
    console.error("tournament records", e);
    return Response.json({ error: "The records can't be read right now.", code: "error" }, { status: 503 });
  }
}
