import { DemoHttpError } from "@/server/request-auth";
import { handleQuickPlay } from "@/server/quick-play/routes";
import { quickPlayStore } from "@/server/quick-play/env";

export const runtime = "nodejs";

/** The signed-in Player's Quick play setting (get, set), authenticated by the sign-in alone. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    return Response.json(await handleQuickPlay({ store: quickPlayStore() }, body, request.headers.get("authorization"), request.headers.get("privy-id-token")));
  } catch (e) {
    if (e instanceof DemoHttpError) return Response.json({ error: e.message, code: e.code }, { status: e.status });
    console.error("quick-play", e);
    return Response.json({ error: "That didn’t go through. Try again in a moment.", code: "error" }, { status: 500 });
  }
}
