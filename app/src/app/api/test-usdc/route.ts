import { DemoHttpError } from "@/server/demo-advance";
import { topUpTestUsdc } from "@/server/test-usdc";

export const runtime = "nodejs";

/** Free test USDC for a purchase on the test cluster (`topUpForPurchase`). */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    return Response.json(await topUpTestUsdc(body));
  } catch (e) {
    if (e instanceof DemoHttpError) return Response.json({ error: e.message, code: e.code }, { status: e.status });
    console.error("test-usdc", e);
    return Response.json({ error: "Test USDC top-up failed.", code: "error" }, { status: 500 });
  }
}
