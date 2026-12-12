import { PublicKey } from "@solana/web3.js";
import { accountPrizes } from "@/server/tournament/view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The prizes an Account won, newest first (prize notifications). Prizes are public on chain; so is this. */
export async function GET(request: Request) {
  const account = new URL(request.url).searchParams.get("account") ?? "";
  try {
    new PublicKey(account);
  } catch {
    return Response.json({ error: "Which Account?", code: "bad-request" }, { status: 400 });
  }
  try {
    const prizes = (await accountPrizes(account)).map((p) => ({ ...p, n: Number(p.n), amount: p.amount?.toString() ?? null }));
    return Response.json({ prizes }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("tournament prizes", e);
    return Response.json({ error: "Your prizes can't be read right now.", code: "error" }, { status: 503 });
  }
}
