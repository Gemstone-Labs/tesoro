import { kycDeps, kycRoute, originOf } from "@/server/kyc/env";
import { startCheck } from "@/server/kyc/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts the ID check for the signing wallet; the Player continues at the returned `url`. */
export const POST = (request: Request) => kycRoute("kyc start", async () => startCheck(kycDeps(originOf(request)), await request.json().catch(() => null), request.headers.get("authorization")));
