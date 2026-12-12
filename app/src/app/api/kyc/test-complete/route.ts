import { kycDeps, kycRoute, originOf } from "@/server/kyc/env";
import { completeTestCheck } from "@/server/kyc/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The test double's page finishes a check here (404 unless `KYC_PROVIDER=test`). */
export const POST = (request: Request) => kycRoute("kyc test", async () => completeTestCheck(kycDeps(originOf(request)), await request.json().catch(() => null)));
